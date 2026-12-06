import type { Queryable } from "../db/client.js";
import { listVocabulary } from "./vocabulary.js";

/**
 * Lectures du graphe social, utilisées par l'API (écrans de l'appli) et par Hemy (ses outils).
 * Les dates sans heure sont renvoyées en texte "AAAA-MM-JJ" pour éviter les décalages de fuseau.
 */

export interface PersonSummary {
  id: string;
  name: string;
  aliases: string[];
  relationship: string | null;
  circle: number | null;
  last_contact_at: string | null;
  days_since_contact: number | null;
  open_commitments: number;
}

const PERSON_SUMMARY_SELECT = /* sql */ `
  SELECT p.id, p.name, p.aliases, p.relationship, p.circle,
         lc.last_contact_at,
         (EXTRACT(EPOCH FROM now() - lc.last_contact_at) / 86400)::int AS days_since_contact,
         (SELECT count(*)::int FROM commitments c WHERE c.person_id = p.id AND c.status = 'open') AS open_commitments
  FROM persons p
  LEFT JOIN LATERAL (
    SELECT max(i.occurred_at) AS last_contact_at
    FROM interaction_participants ip JOIN interactions i ON i.id = ip.interaction_id
    WHERE ip.person_id = p.id
  ) lc ON true
`;

export async function listPeople(
  db: Queryable,
  opts: { sort?: "name" | "circle" | "last_contact"; maxCircle?: number | null } = {},
): Promise<PersonSummary[]> {
  const order =
    opts.sort === "last_contact"
      ? "lc.last_contact_at ASC NULLS FIRST, p.circle ASC NULLS LAST"
      : opts.sort === "name"
        ? "p.name ASC"
        : "p.circle ASC NULLS LAST, p.name ASC";
  const where = opts.maxCircle ? "WHERE p.circle IS NOT NULL AND p.circle <= $1" : "";
  return db.query<PersonSummary>(
    `${PERSON_SUMMARY_SELECT} ${where} ORDER BY ${order}`,
    opts.maxCircle ? [opts.maxCircle] : [],
  );
}

/** Cherche des personnes par nom, surnom, lien, ou par ce qu'on sait d'elles. */
export async function searchPeople(db: Queryable, query: string): Promise<PersonSummary[]> {
  const pattern = `%${query.trim()}%`;
  return db.query<PersonSummary>(
    `${PERSON_SUMMARY_SELECT}
     WHERE p.name ILIKE $1
        OR p.relationship ILIKE $1
        OR EXISTS (SELECT 1 FROM unnest(p.aliases) a WHERE a ILIKE $1)
        OR EXISTS (SELECT 1 FROM facts f WHERE f.person_id = p.id AND f.content ILIKE $1)
     ORDER BY (p.name ILIKE $1) DESC, p.circle ASC NULLS LAST
     LIMIT 20`,
    [pattern],
  );
}

export interface PersonProfile extends PersonSummary {
  birthday: string | null;
  handles: Record<string, string>;
  created_at: string;
  facts: { id: string; category: string; content: string; happened_on: string | null; created_at: string }[];
  relations: { id: string; other_id: string; other_name: string; kind: string; description: string | null; direction: "out" | "in" }[];
  interactions: { id: string; occurred_at: string; channel: string; summary: string; tone: number | null; initiated_by: string | null; with: string[] }[];
  commitments: { id: string; kind: string; owner: string; description: string; due_date: string | null; status: string }[];
}

export async function getPerson(db: Queryable, id: string): Promise<PersonProfile | null> {
  const [person] = await db.query<PersonSummary & { birthday: string | null; handles: Record<string, string>; created_at: string }>(
    `SELECT s.*, p.birthday, p.handles, p.created_at
     FROM (${PERSON_SUMMARY_SELECT} WHERE p.id = $1) s JOIN persons p ON p.id = s.id`,
    [id],
  );
  if (!person) return null;

  const [facts, relations, interactions, commitments] = await Promise.all([
    db.query<PersonProfile["facts"][number]>(
      `SELECT id, category, content, happened_on::text, created_at FROM facts
       WHERE person_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [id],
    ),
    db.query<PersonProfile["relations"][number]>(
      `SELECT r.id, o.id AS other_id, o.name AS other_name, r.kind, r.description,
              CASE WHEN r.person_a = $1 THEN 'out' ELSE 'in' END AS direction
       FROM relations r
       JOIN persons o ON o.id = CASE WHEN r.person_a = $1 THEN r.person_b ELSE r.person_a END
       WHERE r.person_a = $1 OR r.person_b = $1
       ORDER BY o.name`,
      [id],
    ),
    db.query<PersonProfile["interactions"][number]>(
      `SELECT i.id, i.occurred_at, i.channel, i.summary, i.tone, i.initiated_by,
              ARRAY(SELECT o.name FROM interaction_participants ip2 JOIN persons o ON o.id = ip2.person_id
                    WHERE ip2.interaction_id = i.id AND ip2.person_id <> $1 ORDER BY o.name) AS with
       FROM interactions i JOIN interaction_participants ip ON ip.interaction_id = i.id
       WHERE ip.person_id = $1
       ORDER BY i.occurred_at DESC LIMIT 30`,
      [id],
    ),
    db.query<PersonProfile["commitments"][number]>(
      `SELECT id, kind, owner, description, due_date::text, status FROM commitments
       WHERE person_id = $1 ORDER BY (status = 'open') DESC, due_date ASC NULLS LAST, created_at DESC LIMIT 50`,
      [id],
    ),
  ]);

  return { ...person, facts, relations, interactions, commitments };
}

export interface UpcomingItem {
  type: "commitment" | "birthday";
  id: string;
  person_id: string;
  person_name: string;
  date: string | null;
  kind: string;
  owner: string | null;
  description: string;
  overdue: boolean;
}

/**
 * Ce qui arrive dans les `days` prochains jours : engagements ouverts (y compris en retard)
 * et anniversaires. `today` est la date locale de l'utilisateur ("AAAA-MM-JJ").
 */
export async function getUpcoming(db: Queryable, today: string, days = 14): Promise<UpcomingItem[]> {
  const commitments = await db.query<UpcomingItem>(
    `SELECT 'commitment' AS type, c.id, p.id AS person_id, p.name AS person_name,
            c.due_date::text AS date, c.kind, c.owner, c.description,
            (c.due_date < $1::date) AS overdue
     FROM commitments c JOIN persons p ON p.id = c.person_id
     WHERE c.status = 'open' AND c.due_date IS NOT NULL AND c.due_date <= $1::date + $2::int
     ORDER BY c.due_date`,
    [today, days],
  );

  // Anniversaires : on compare le "MM-JJ" à la fenêtre de dates, année comprise.
  const birthdays = await db.query<UpcomingItem>(
    `SELECT 'birthday' AS type, p.id, p.id AS person_id, p.name AS person_name,
            d.day::date::text AS date, 'anniversaire' AS kind, NULL AS owner,
            'Anniversaire de ' || p.name AS description, false AS overdue
     FROM persons p
     JOIN generate_series($1::date, $1::date + $2::int, interval '1 day') AS d(day)
       ON to_char(d.day, 'MM-DD') = right(p.birthday, 5)
     WHERE p.birthday IS NOT NULL
     ORDER BY d.day`,
    [today, days],
  );

  return [...commitments, ...birthdays].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
}

export interface MemoryHit {
  type: "fact" | "interaction" | "note";
  id: string;
  person_id: string | null;
  person_name: string | null;
  text: string;
  date: string;
}

/** Recherche plein texte simple dans tout ce que Hemy sait : faits, échanges, notes brutes. */
export async function searchMemory(db: Queryable, query: string, limit = 30): Promise<MemoryHit[]> {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3);
  if (words.length === 0) return [];
  const patterns = words.map((w) => `%${w}%`);
  return db.query<MemoryHit>(
    `WITH hits AS (
       SELECT 'fact' AS type, f.id, p.id AS person_id, p.name AS person_name, f.content AS text, f.created_at AS date
       FROM facts f JOIN persons p ON p.id = f.person_id
       UNION ALL
       SELECT 'interaction', i.id, NULL, (SELECT string_agg(o.name, ', ') FROM interaction_participants ip
                                          JOIN persons o ON o.id = ip.person_id WHERE ip.interaction_id = i.id),
              i.summary, i.occurred_at
       FROM interactions i
       UNION ALL
       SELECT 'note', n.id, NULL, NULL, n.content, n.occurred_at FROM notes n
     )
     SELECT type, id, person_id, person_name, text, date,
            (SELECT count(*) FROM unnest($1::text[]) w WHERE hits.text ILIKE w OR COALESCE(hits.person_name, '') ILIKE w)::int AS score
     FROM hits
     WHERE hits.text ILIKE ANY($1::text[]) OR COALESCE(hits.person_name, '') ILIKE ANY($1::text[])
     ORDER BY score DESC, date DESC
     LIMIT $2`,
    [patterns, limit],
  );
}

/** Contexte donné à l'extraction : qui Hemy connaît déjà, et les engagements en cours. */
export async function extractionContext(db: Queryable) {
  const people = await db.query<{ id: string; name: string; aliases: string[]; relationship: string | null; recent_facts: string[] }>(
    `SELECT p.id, p.name, p.aliases, p.relationship,
            ARRAY(SELECT f.content FROM facts f WHERE f.person_id = p.id ORDER BY f.created_at DESC LIMIT 3) AS recent_facts
     FROM persons p ORDER BY p.name`,
  );
  const openCommitments = await db.query<{ id: string; person_name: string; kind: string; description: string; due_date: string | null }>(
    `SELECT c.id, p.name AS person_name, c.kind, c.description, c.due_date::text
     FROM commitments c JOIN persons p ON p.id = c.person_id
     WHERE c.status = 'open' ORDER BY c.due_date ASC NULLS LAST`,
  );
  const vocabulary = await listVocabulary(db);
  return { people, openCommitments, vocabulary };
}

export type ExtractionContext = Awaited<ReturnType<typeof extractionContext>>;
