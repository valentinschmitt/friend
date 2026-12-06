import type { Queryable } from "../db/client.js";
import { getPerson, type PersonProfile } from "./queries.js";

/**
 * Le tour du cercle : Hemy passe tes relations en revue une par une, avec toi, de vive voix.
 * On retient la date du dernier passage de chaque personne (`persons.reviewed_at`) : un tour
 * peut s'étaler sur plusieurs conversations et reprend là où il s'était arrêté.
 *
 * Une personne passée en revue il y a moins de TOUR_DAYS jours est considérée comme faite.
 */
export const TOUR_DAYS = 30;

export interface TourStep {
  /** La prochaine personne à passer en revue, avec sa fiche ; null quand le tour est fini. */
  next: PersonProfile | null;
  /** Personnes passées en revue depuis moins de TOUR_DAYS jours, sur le total concerné. */
  done: number;
  total: number;
}

/**
 * Marque `doneId` comme passée en revue, puis renvoie la suivante : d'abord celles qui ne
 * l'ont jamais été, les plus proches en premier ; à proximité égale, celles qu'on n'a pas vues
 * depuis le plus longtemps. `maxCircle` limite le tour aux cercles 1 à N.
 */
export async function tourNext(
  db: Queryable,
  opts: { doneId?: string | null; maxCircle?: number | null } = {},
): Promise<TourStep> {
  if (opts.doneId) {
    await db.query(`UPDATE persons SET reviewed_at = now() WHERE id = $1`, [opts.doneId]).catch(() => undefined);
  }

  const scope = opts.maxCircle ? `p.circle IS NOT NULL AND p.circle <= $1` : "true";
  const params = opts.maxCircle ? [opts.maxCircle] : [];
  const recent = `p.reviewed_at > now() - interval '${TOUR_DAYS} days'`;

  const [counts] = await db.query<{ done: number; total: number }>(
    `SELECT count(*) FILTER (WHERE ${recent})::int AS done, count(*)::int AS total FROM persons p WHERE ${scope}`,
    params,
  );
  const [candidate] = await db.query<{ id: string }>(
    `SELECT p.id
     FROM persons p
     LEFT JOIN LATERAL (
       SELECT max(i.occurred_at) AS last_contact_at
       FROM interaction_participants ip JOIN interactions i ON i.id = ip.interaction_id
       WHERE ip.person_id = p.id
     ) lc ON true
     WHERE ${scope} AND (p.reviewed_at IS NULL OR NOT (${recent}))
     ORDER BY p.reviewed_at ASC NULLS FIRST, p.circle ASC NULLS LAST, lc.last_contact_at ASC NULLS FIRST, p.name ASC
     LIMIT 1`,
    params,
  );

  return {
    next: candidate ? await getPerson(db, candidate.id) : null,
    done: counts?.done ?? 0,
    total: counts?.total ?? 0,
  };
}
