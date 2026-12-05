import type { Queryable } from "../db/client.js";

export const DRAFT_CHANNELS = ["whatsapp", "sms", "telegram", "instagram", "messenger"] as const;
export type DraftChannel = (typeof DRAFT_CHANNELS)[number];

export interface Draft {
  id: string;
  person_id: string;
  person_name: string;
  handles: Record<string, string>;
  channel: DraftChannel;
  content: string;
  rationale: string | null;
  status: "pending" | "sent" | "discarded";
  created_at: string;
}

const DRAFT_SELECT = /* sql */ `
  SELECT d.id, d.person_id, p.name AS person_name, p.handles, d.channel, d.content, d.rationale, d.status, d.created_at
  FROM drafts d JOIN persons p ON p.id = d.person_id
`;

export async function createDraft(
  db: Queryable,
  input: { personId: string; channel: DraftChannel; content: string; rationale: string | null; conversationId: string | null },
): Promise<Draft> {
  const [row] = await db.query<{ id: string }>(
    `INSERT INTO drafts (person_id, channel, content, rationale, conversation_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [input.personId, input.channel, input.content, input.rationale, input.conversationId],
  );
  const [draft] = await db.query<Draft>(`${DRAFT_SELECT} WHERE d.id = $1`, [row!.id]);
  return draft!;
}

/**
 * Les brouillons en attente. `fromChat` : seulement ceux nés d'une discussion avec Hemy
 * (ceux de la revue du matin s'affichent dans l'écran Aujourd'hui).
 */
export async function listDrafts(
  db: Queryable,
  opts: { status?: Draft["status"]; fromChat?: boolean } = {},
): Promise<Draft[]> {
  const chat = opts.fromChat ? "AND d.conversation_id IS NOT NULL" : "";
  return db.query<Draft>(`${DRAFT_SELECT} WHERE d.status = $1 ${chat} ORDER BY d.created_at DESC`, [opts.status ?? "pending"]);
}

export async function getDrafts(db: Queryable, ids: string[]): Promise<Draft[]> {
  if (ids.length === 0) return [];
  return db.query<Draft>(`${DRAFT_SELECT} WHERE d.id = ANY($1::uuid[])`, [ids]);
}

/**
 * "Envoyé" veut dire : tu as appuyé sur Envoyer et l'appli de messagerie s'est ouverte.
 * On le note comme un échange, pour que Hemy sache que tu as pris des nouvelles.
 */
export async function markDraftSent(db: Queryable, id: string, finalContent?: string): Promise<Draft | null> {
  const [draft] = await db.query<{ id: string; person_id: string; channel: string; content: string }>(
    `UPDATE drafts SET status = 'sent', sent_at = now(), content = COALESCE($2, content)
     WHERE id = $1 AND status = 'pending' RETURNING id, person_id, channel, content`,
    [id, finalContent ?? null],
  );
  if (!draft) return null;
  const [interaction] = await db.query<{ id: string }>(
    `INSERT INTO interactions (occurred_at, channel, summary, tone, initiated_by)
     VALUES (now(), 'message', $1, NULL, 'moi') RETURNING id`,
    [`Message envoyé (${draft.channel}) : « ${draft.content} »`],
  );
  await db.query(`INSERT INTO interaction_participants (interaction_id, person_id) VALUES ($1, $2)`, [
    interaction!.id,
    draft.person_id,
  ]);
  const [full] = await db.query<Draft>(`${DRAFT_SELECT} WHERE d.id = $1`, [id]);
  return full ?? null;
}

export async function discardDraft(db: Queryable, id: string): Promise<boolean> {
  const rows = await db.query(`UPDATE drafts SET status = 'discarded' WHERE id = $1 AND status = 'pending' RETURNING id`, [id]);
  return rows.length > 0;
}
