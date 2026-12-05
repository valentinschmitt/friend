import { z } from "zod";
import type { Db, Queryable } from "../db/client.js";
import { createDraft, DRAFT_CHANNELS, getDrafts, type Draft } from "./drafts.js";
import { getUpcoming, listPeople, type UpcomingItem } from "./queries.js";

/**
 * La revue du matin : chaque jour, Hemy passe le cercle en revue et propose 2 ou 3 gestes
 * (prendre des nouvelles, souhaiter un anniversaire, tenir une promesse…), avec un brouillon
 * quand le geste passe par un message. Une revue par jour, préparée la nuit par une tâche
 * planifiée, ou à la demande si elle manque.
 */

export const ReviewOutputSchema = z.object({
  intro: z.string().describe("Une phrase pour ouvrir la journée, chaleureuse et concrète"),
  gestures: z
    .array(
      z.object({
        person_id: z.string().describe("L'id de la personne, tel qu'il figure dans la liste du cercle"),
        action: z.string().describe("Le geste, court et à l'impératif : « Demande à Léa comment s'est passé son entretien »"),
        why: z.string().describe("Pourquoi aujourd'hui, en une ou deux phrases appuyées sur la mémoire"),
        message: z
          .object({ channel: z.enum(DRAFT_CHANNELS), content: z.string() })
          .nullable()
          .describe("Un brouillon si le geste passe par un message écrit, sinon null"),
      }),
    )
    .describe("2 ou 3 gestes, du plus important au moins important"),
});

export type ReviewOutput = z.infer<typeof ReviewOutputSchema>;

export interface ReviewPerson {
  id: string;
  name: string;
  relationship: string | null;
  circle: number | null;
  birthday: string | null;
  days_since_contact: number | null;
  last_contact_summary: string | null;
  recent_facts: string[];
  open_commitments: { kind: string; owner: string; description: string; due_date: string | null }[];
  /** Les canaux connus pour la joindre : whatsapp, sms… */
  channels: string[];
}

/** Ce que Hemy voit pour préparer la revue. */
export interface ReviewContext {
  people: ReviewPerson[];
  upcoming: UpcomingItem[];
  /** Ce qui a été proposé les jours précédents, pour varier. `done` : le brouillon a été envoyé. */
  recentSuggestions: { day: string; person_name: string; action: string; done: boolean }[];
}

export type Reviewer = (input: { context: ReviewContext; todayIso: string; todayLong: string }) => Promise<ReviewOutput>;

export interface ReviewItem {
  person_id: string;
  person_name: string;
  action: string;
  why: string;
  draft: Draft | null;
}

export interface Review {
  day: string;
  intro: string;
  items: ReviewItem[];
  created_at: string;
}

interface StoredItem {
  person_id: string;
  person_name: string;
  action: string;
  why: string;
  draft_id: string | null;
}

/** Au-delà, la liste deviendrait trop longue pour une seule revue. */
const MAX_PEOPLE = 150;
const MAX_GESTURES = 3;

const HANDLE_CHANNELS: Record<string, string> = {
  whatsapp: "whatsapp",
  phone: "sms",
  telegram: "telegram",
  instagram: "instagram",
  messenger: "messenger",
};

export async function reviewContext(db: Queryable, today: string): Promise<ReviewContext> {
  const summaries = (await listPeople(db, { sort: "circle" })).slice(0, MAX_PEOPLE);
  const ids = summaries.map((p) => p.id);

  const [details, commitments, upcoming, recentSuggestions] = await Promise.all([
    db.query<{ id: string; birthday: string | null; handles: Record<string, string>; recent_facts: string[]; last_contact_summary: string | null }>(
      `SELECT p.id, p.birthday, p.handles,
              ARRAY(SELECT f.content FROM facts f WHERE f.person_id = p.id ORDER BY f.created_at DESC LIMIT 3) AS recent_facts,
              (SELECT i.summary FROM interactions i JOIN interaction_participants ip ON ip.interaction_id = i.id
               WHERE ip.person_id = p.id ORDER BY i.occurred_at DESC LIMIT 1) AS last_contact_summary
       FROM persons p WHERE p.id = ANY($1::uuid[])`,
      [ids],
    ),
    db.query<{ person_id: string; kind: string; owner: string; description: string; due_date: string | null }>(
      `SELECT person_id, kind, owner, description, due_date::text FROM commitments
       WHERE status = 'open' AND person_id = ANY($1::uuid[]) ORDER BY due_date ASC NULLS LAST`,
      [ids],
    ),
    getUpcoming(db, today, 14),
    db.query<ReviewContext["recentSuggestions"][number]>(
      `SELECT r.day::text AS day, i->>'person_name' AS person_name, i->>'action' AS action,
              COALESCE(d.status = 'sent', false) AS done
       FROM reviews r
       CROSS JOIN LATERAL jsonb_array_elements(r.items) AS i
       LEFT JOIN drafts d ON d.id = (i->>'draft_id')::uuid
       WHERE r.day >= $1::date - 7 AND r.day < $1::date
       ORDER BY r.day DESC`,
      [today],
    ),
  ]);

  const byId = new Map(details.map((d) => [d.id, d]));
  const people = summaries.map((p): ReviewPerson => {
    const d = byId.get(p.id);
    return {
      id: p.id,
      name: p.name,
      relationship: p.relationship,
      circle: p.circle,
      birthday: d?.birthday ?? null,
      days_since_contact: p.days_since_contact,
      last_contact_summary: d?.last_contact_summary ?? null,
      recent_facts: d?.recent_facts ?? [],
      open_commitments: commitments
        .filter((c) => c.person_id === p.id)
        .map(({ kind, owner, description, due_date }) => ({ kind, owner, description, due_date })),
      channels: Object.entries(d?.handles ?? {})
        .filter(([key, value]) => value && HANDLE_CHANNELS[key])
        .map(([key]) => HANDLE_CHANNELS[key]!),
    };
  });

  return { people, upcoming, recentSuggestions };
}

export async function getReview(db: Queryable, day: string): Promise<Review | null> {
  const [row] = await db.query<{ day: string; intro: string; items: StoredItem[]; created_at: string }>(
    `SELECT day::text AS day, intro, items, created_at FROM reviews WHERE day = $1::date`,
    [day],
  );
  if (!row) return null;
  const drafts = await getDrafts(
    db,
    row.items.flatMap((i) => (i.draft_id ? [i.draft_id] : [])),
  );
  const draftById = new Map(drafts.map((d) => [d.id, d]));
  return {
    day: row.day,
    intro: row.intro,
    created_at: row.created_at,
    items: row.items.map(({ draft_id, ...item }) => ({ ...item, draft: (draft_id && draftById.get(draft_id)) || null })),
  };
}

/** Les brouillons encore en attente des revues `day` (ou d'avant, avec `before`). */
const REVIEW_DRAFTS = (op: "=" | "<") => /* sql */ `
  SELECT (i->>'draft_id')::uuid FROM reviews r CROSS JOIN LATERAL jsonb_array_elements(r.items) AS i
  WHERE r.day ${op} $1::date AND i->>'draft_id' IS NOT NULL`;

/**
 * Renvoie la revue du jour, en la préparant si elle n'existe pas (ou si `refresh`).
 * Si deux demandes arrivent en même temps (tâche de nuit et appli), la première enregistrée gagne.
 */
export async function ensureReview(
  db: Db,
  reviewer: Reviewer,
  opts: { day: string; dayLong: string; refresh?: boolean },
): Promise<Review> {
  if (!opts.refresh) {
    const existing = await getReview(db, opts.day);
    if (existing) return existing;
  }

  const context = await reviewContext(db, opts.day);
  const output: ReviewOutput =
    context.people.length === 0
      ? {
          intro: "Ta mémoire est encore vide. Dicte une note sur un proche dans l'onglet Noter, et demain je te proposerai des idées.",
          gestures: [],
        }
      : await reviewer({ context, todayIso: opts.day, todayLong: opts.dayLong });

  const known = new Map(context.people.map((p) => [p.id, p]));
  const gestures = output.gestures.filter((g) => known.has(g.person_id) && g.action.trim()).slice(0, MAX_GESTURES);

  await db.transaction(async (tx) => {
    // Les brouillons des revues passées ne sont plus d'actualité (« bon anniversaire » d'hier…).
    await tx.query(`UPDATE drafts SET status = 'discarded' WHERE status = 'pending' AND id IN (${REVIEW_DRAFTS("<")})`, [opts.day]);
    if (opts.refresh) {
      await tx.query(`UPDATE drafts SET status = 'discarded' WHERE status = 'pending' AND id IN (${REVIEW_DRAFTS("=")})`, [opts.day]);
      await tx.query(`DELETE FROM reviews WHERE day = $1::date`, [opts.day]);
    }
    const inserted = await tx.query(
      `INSERT INTO reviews (day, intro, items) VALUES ($1::date, $2, '[]'::jsonb) ON CONFLICT (day) DO NOTHING RETURNING day`,
      [opts.day, output.intro.trim()],
    );
    if (inserted.length === 0) return; // déjà préparée entre-temps

    const items: StoredItem[] = [];
    for (const g of gestures) {
      const person = known.get(g.person_id)!;
      const content = g.message?.content.trim();
      const draft = content
        ? await createDraft(tx, { personId: person.id, channel: g.message!.channel, content, rationale: g.why.trim(), conversationId: null })
        : null;
      items.push({ person_id: person.id, person_name: person.name, action: g.action.trim(), why: g.why.trim(), draft_id: draft?.id ?? null });
    }
    await tx.query(`UPDATE reviews SET items = $2::jsonb WHERE day = $1::date`, [opts.day, JSON.stringify(items)]);
  });

  return (await getReview(db, opts.day))!;
}

/** "2026-12-05" + 3 jours → "2026-12-08" */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function teaserLine(u: UpcomingItem): string {
  if (u.type === "birthday") return `C'est l'anniversaire de ${u.person_name}`;
  if (u.kind === "promesse" && u.owner === "moi") return `Ta promesse à ${u.person_name} : ${u.description}`;
  return `${u.person_name} : ${u.description}`;
}

/**
 * Le texte des notifications des prochains jours : ce qui est daté (anniversaires, choses à
 * suivre, promesses). `body` est null les jours sans rien de daté ; l'appli met alors un texte général.
 * Le téléphone programme ces notifications à l'avance : elles tombent à l'heure exacte.
 */
export async function reviewTeasers(db: Queryable, today: string, days: number): Promise<{ day: string; body: string | null }[]> {
  const upcoming = (await getUpcoming(db, today, days - 1)).filter((u) => !u.overdue && u.date);
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(today, i);
    const lines = upcoming.filter((u) => u.date === day).map(teaserLine);
    if (lines.length === 0) return { day, body: null };
    const more = lines.length - 2;
    return { day, body: `${lines.slice(0, 2).join(" · ")}${more > 0 ? ` · et ${more} autre${more > 1 ? "s" : ""} chose${more > 1 ? "s" : ""}` : ""}` };
  });
}
