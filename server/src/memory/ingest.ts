import type { Queryable } from "../db/client.js";
import { cleanBirthday, cleanDate } from "./dates.js";
import type { Extraction } from "./extraction.js";

const TONE_VALUES = { tres_negatif: -2, negatif: -1, neutre: 0, positif: 1, tres_positif: 2 } as const;

export interface IngestSummary {
  /** `details` : ce qui a été rangé sur la fiche elle-même (anniversaire, lien, cercle, surnoms). */
  people: { id: string; name: string; isNew: boolean; details: string[] }[];
  facts: number;
  relations: number;
  interactions: number;
  commitments: number;
  completedCommitments: number;
}

const CIRCLE_LABELS: Record<number, string> = { 1: "intime", 2: "proche", 3: "ami", 4: "connaissance", 5: "périphérie" };

/** "11-29" → "29 novembre" ; "1990-11-29" → "29 novembre 1990". */
export function birthdayLabel(birthday: string): string {
  const full = birthday.length === 5 ? `2000-${birthday}` : birthday;
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", timeZone: "UTC" };
  if (birthday.length !== 5) options.year = "numeric";
  return new Intl.DateTimeFormat("fr-FR", options).format(new Date(`${full}T00:00:00Z`));
}

/** Ce qui change sur une fiche, en mots ; `before` absent pour une nouvelle personne. */
function personDetails(
  next: { relationship: string | null; circle: number | null; birthday: string | null; aliases: string[] },
  before?: { relationship: string | null; circle: number | null; birthday: string | null; aliases: string[] },
): string[] {
  const details: string[] = [];
  if (next.birthday && next.birthday !== before?.birthday) details.push(`anniversaire le ${birthdayLabel(next.birthday)}`);
  if (next.relationship && next.relationship !== before?.relationship) details.push(`lien : ${next.relationship}`);
  if (next.circle && next.circle !== before?.circle) details.push(`cercle ${next.circle} (${CIRCLE_LABELS[next.circle]})`);
  const newAliases = next.aliases.filter((a) => !before?.aliases.includes(a));
  if (newAliases.length) details.push(`surnom${newAliases.length > 1 ? "s" : ""} : ${newAliases.join(", ")}`);
  return details;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clampCircle(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.min(5, Math.max(1, Math.round(value)));
}

/**
 * Applique ce que l'IA a compris d'une note au graphe social.
 * À appeler dans une transaction : tout est écrit, ou rien.
 *
 * Les éléments qui pointent vers une personne inconnue sont ignorés plutôt que de faire
 * échouer toute la note : une petite erreur du modèle ne doit pas tout bloquer.
 */
export async function applyExtraction(
  tx: Queryable,
  extraction: Extraction,
  note: { id: string; occurredAt: Date },
): Promise<IngestSummary> {
  const summary: IngestSummary = {
    people: [],
    facts: 0,
    relations: 0,
    interactions: 0,
    commitments: 0,
    completedCommitments: 0,
  };
  const idByRef = new Map<string, string>();

  // 1. Personnes : on met à jour celles qu'on connaît, on crée les autres.
  for (const p of extraction.people) {
    const name = p.name.trim();
    if (!name) continue;
    const circle = clampCircle(p.circle);
    const birthday = cleanBirthday(p.birthday);
    const aliases = p.aliases.map((a) => a.trim()).filter(Boolean);

    type Row = { id: string; name: string; relationship: string | null; circle: number | null; birthday: string | null; aliases: string[] };
    let existing: Row | undefined;
    if (p.existing_id && UUID.test(p.existing_id)) {
      [existing] = await tx.query<Row>(
        "SELECT id, name, relationship, circle, birthday, aliases FROM persons WHERE id = $1",
        [p.existing_id],
      );
    }
    const next = { relationship: p.relationship_to_me?.trim() || null, circle, birthday, aliases };

    if (existing) {
      // On complète sans effacer : un champ null dans l'extraction ne remplace rien.
      await tx.query(
        `UPDATE persons SET
           relationship = COALESCE($2, relationship),
           circle       = COALESCE($3, circle),
           birthday     = COALESCE($4, birthday),
           aliases      = ARRAY(SELECT DISTINCT unnest(aliases || $5::text[])),
           updated_at   = now()
         WHERE id = $1`,
        [existing.id, next.relationship, circle, birthday, aliases],
      );
      idByRef.set(p.ref, existing.id);
      summary.people.push({ id: existing.id, name: existing.name, isNew: false, details: personDetails(next, existing) });
    } else {
      const [created] = await tx.query<{ id: string }>(
        `INSERT INTO persons (name, aliases, relationship, circle, birthday)
         VALUES ($1, $2::text[], $3, $4, $5) RETURNING id`,
        [name, aliases, next.relationship, circle, birthday],
      );
      idByRef.set(p.ref, created!.id);
      summary.people.push({ id: created!.id, name, isNew: true, details: personDetails(next) });
    }
  }

  // 2. Faits
  for (const f of extraction.facts) {
    const personId = idByRef.get(f.person_ref);
    if (!personId || !f.content.trim()) continue;
    await tx.query(
      `INSERT INTO facts (person_id, category, content, happened_on, note_id) VALUES ($1, $2, $3, $4, $5)`,
      [personId, f.category, f.content.trim(), cleanDate(f.happened_on), note.id],
    );
    summary.facts++;
  }

  // 3. Relations entre personnes (les arêtes du graphe)
  for (const r of extraction.relations) {
    const a = idByRef.get(r.person_a_ref);
    const b = idByRef.get(r.person_b_ref);
    if (!a || !b || a === b || !r.kind.trim()) continue;
    await tx.query(
      `INSERT INTO relations (person_a, person_b, kind, description, note_id) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (person_a, person_b, kind)
       DO UPDATE SET description = COALESCE(EXCLUDED.description, relations.description)`,
      [a, b, r.kind.trim(), r.description, note.id],
    );
    summary.relations++;
  }

  // 4. Interactions
  for (const i of extraction.interactions) {
    const participants = [...new Set(i.person_refs.map((ref) => idByRef.get(ref)).filter((id): id is string => !!id))];
    if (participants.length === 0) continue;
    const day = cleanDate(i.occurred_on);
    // Si l'échange est daté du jour de la note, on garde l'heure de la note.
    const occurredAt = day && day !== note.occurredAt.toISOString().slice(0, 10) ? `${day}T12:00:00Z` : note.occurredAt.toISOString();
    const [interaction] = await tx.query<{ id: string }>(
      `INSERT INTO interactions (occurred_at, channel, summary, tone, initiated_by, note_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [occurredAt, i.channel, i.summary, TONE_VALUES[i.tone], i.initiated_by, note.id],
    );
    for (const personId of participants) {
      await tx.query(`INSERT INTO interaction_participants (interaction_id, person_id) VALUES ($1, $2)`, [
        interaction!.id,
        personId,
      ]);
    }
    summary.interactions++;
  }

  // 5. Engagements : promesses, choses à suivre, événements
  for (const c of extraction.commitments) {
    const personId = idByRef.get(c.person_ref);
    if (!personId || !c.description.trim()) continue;
    await tx.query(
      `INSERT INTO commitments (person_id, kind, owner, description, due_date, note_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [personId, c.kind, c.owner, c.description.trim(), cleanDate(c.due_date), note.id],
    );
    summary.commitments++;
  }

  // 6. Engagements que la note montre comme accomplis
  const doneIds = extraction.completed_commitment_ids.filter((id) => UUID.test(id));
  if (doneIds.length > 0) {
    const done = await tx.query(
      `UPDATE commitments SET status = 'done', done_at = now()
       WHERE id = ANY($1::uuid[]) AND status = 'open' RETURNING id`,
      [doneIds],
    );
    summary.completedCommitments = done.length;
  }

  return summary;
}

/**
 * Le résumé en mots, pour Hemy (outil remember) : tout ce qui a été enregistré, y compris
 * ce qui est rangé sur la fiche (un anniversaire n'est pas un « fait » mais il est bien retenu).
 */
export function describeSummary(summary: IngestSummary): string {
  const lines = summary.people.map((p) => {
    const head = p.isNew ? `${p.name} (nouvelle fiche)` : p.name;
    return p.details.length ? `- ${head} : ${p.details.join(", ")}` : `- ${head}`;
  });
  const counts = (
    [
      [summary.facts, "fait", "faits"],
      [summary.interactions, "échange", "échanges"],
      [summary.commitments, "chose à suivre", "choses à suivre"],
      [summary.relations, "lien entre personnes", "liens entre personnes"],
      [summary.completedCommitments, "engagement marqué comme tenu", "engagements marqués comme tenus"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n > 1 ? many : one}`);
  const nothing = lines.length === 0 && counts.length === 0;
  if (nothing) return "Rien n'a été enregistré : le texte ne contenait aucune information exploitable sur une personne.";
  return ["Enregistré dans la mémoire.", ...lines, ...(counts.length ? [`Et : ${counts.join(", ")}.`] : [])].join("\n");
}
