import { randomUUID } from "node:crypto";
import type { Db, Queryable } from "../db/client.js";
import { markDraftSent, type Draft } from "../memory/drafts.js";
import type { Extractor } from "../memory/notes.js";
import { digestChannels, purgeOldMessages, type DigestResult } from "./digest.js";
import type { MatrixClient } from "./matrix.js";
import { getState, rememberHandle, setFollow, setState, syncMessaging, type SyncResult } from "./sync.js";

/** Ce dont les messageries ont besoin. Sans `client`, elles sont simplement désactivées. */
export interface MessagingDeps {
  client?: MatrixClient;
  extract: Extractor;
  userName: string;
  timezone: string;
  retentionDays: number;
}

export interface Channel {
  room_id: string;
  network: string;
  name: string | null;
  is_group: boolean;
  person_id: string | null;
  person_name: string | null;
  follow: boolean;
  last_message_at: string | null;
  last_from_me: boolean | null;
  pending_messages: number;
}

const CHANNEL_SELECT = /* sql */ `
  SELECT c.room_id, c.network, c.name, c.is_group, c.person_id, p.name AS person_name, c.follow,
         c.last_message_at, c.last_from_me,
         (SELECT count(*)::int FROM channel_messages m WHERE m.room_id = c.room_id AND NOT m.digested) AS pending_messages
  FROM channels c LEFT JOIN persons p ON p.id = c.person_id
`;

export async function listChannels(db: Queryable): Promise<Channel[]> {
  return db.query<Channel>(`${CHANNEL_SELECT} ORDER BY c.follow DESC, c.last_message_at DESC NULLS LAST LIMIT 500`);
}

export async function getChannel(db: Queryable, roomId: string): Promise<Channel | null> {
  const [channel] = await db.query<Channel>(`${CHANNEL_SELECT} WHERE c.room_id = $1`, [roomId]);
  return channel ?? null;
}

export class MessagingError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 503 = 409,
  ) {
    super(message);
  }
}

function requireClient(deps: MessagingDeps): MatrixClient {
  if (!deps.client) {
    throw new MessagingError("Les messageries ne sont pas branchées : MATRIX_HOMESERVER_URL et MATRIX_ACCESS_TOKEN manquent.", 503);
  }
  return deps.client;
}

/** Relier une conversation à une fiche, et choisir si Hemy la suit. */
export async function updateChannel(
  db: Db,
  deps: MessagingDeps,
  roomId: string,
  changes: { follow?: boolean; person_id?: string | null },
): Promise<Channel> {
  const channel = await getChannel(db, roomId);
  if (!channel) throw new MessagingError("Conversation introuvable", 404);
  if (changes.person_id !== undefined) {
    if (changes.person_id && channel.is_group) throw new MessagingError("Une conversation de groupe ne se relie pas à une fiche.");
    await db.query(`UPDATE channels SET person_id = $2, updated_at = now() WHERE room_id = $1`, [roomId, changes.person_id]);
    if (changes.person_id) await rememberHandle(db, roomId, changes.person_id);
  }
  if (changes.follow !== undefined && changes.follow !== channel.follow) {
    await setFollow(db, changes.follow ? requireClient(deps) : undefined, roomId, changes.follow);
  }
  return (await getChannel(db, roomId))!;
}

export interface MessagingRun {
  sync: SyncResult;
  digest: DigestResult;
  purged: { messages: number; notes: number };
}

/** Un passage complet : lire les nouveaux messages, en tirer la mémoire, effacer ce qui a fait son temps. */
export async function runMessaging(db: Db, deps: MessagingDeps, opts: { digest?: boolean; deadline?: number } = {}): Promise<MessagingRun> {
  const client = requireClient(deps);
  const sync = await syncMessaging(db, client);
  await setState(db, "synced_at", new Date().toISOString());
  const digest = opts.digest === false
    ? { digested: 0, failed: 0, remaining: 0 }
    : await digestChannels(db, deps.extract, { userName: deps.userName, timezone: deps.timezone, deadline: opts.deadline });
  const purged = await purgeOldMessages(db, deps.retentionDays);
  return { sync, digest, purged };
}

export async function messagingStatus(db: Db, deps: MessagingDeps) {
  if (!deps.client) return { enabled: false as const };
  return {
    enabled: true as const,
    user_id: await deps.client.whoami().catch(() => null),
    synced_at: (await getState(db, "synced_at")) ?? null,
    retention_days: deps.retentionDays,
  };
}

/** Les derniers messages échangés avec une personne, dans les conversations suivies. */
export async function recentMessages(db: Queryable, personId: string, limit = 40) {
  const rows = await db.query<{ network: string; from_me: boolean; sender_name: string | null; body: string; sent_at: string }>(
    `SELECT * FROM (
       SELECT c.network, m.from_me, m.sender_name, m.body, m.sent_at
       FROM channel_messages m JOIN channels c ON c.room_id = m.room_id
       WHERE c.person_id = $1 AND c.follow
       ORDER BY m.sent_at DESC LIMIT $2
     ) recent ORDER BY sent_at`,
    [personId, limit],
  );
  return rows;
}

/**
 * Envoie un brouillon par la passerelle, dans la conversation privée avec la personne sur la
 * messagerie du brouillon. Uniquement sur ton action (bouton dans l'appli) : Hemy n'appelle jamais ça seul.
 */
export async function sendDraft(db: Db, deps: MessagingDeps, draftId: string, finalContent?: string): Promise<Draft> {
  const client = requireClient(deps);
  const [draft] = await db.query<{ person_id: string; channel: string; content: string; status: string }>(
    `SELECT person_id, channel, content, status FROM drafts WHERE id = $1`,
    [draftId],
  );
  if (!draft) throw new MessagingError("Brouillon introuvable", 404);
  if (draft.status !== "pending") throw new MessagingError("Ce brouillon a déjà été envoyé ou écarté.");
  const [channel] = await db.query<{ room_id: string }>(
    `SELECT room_id FROM channels WHERE person_id = $1 AND network = $2 AND NOT is_group
     ORDER BY last_message_at DESC NULLS LAST LIMIT 1`,
    [draft.person_id, draft.channel],
  );
  if (!channel) throw new MessagingError("Aucune conversation reliée à cette personne sur cette messagerie.");

  // On réserve le brouillon avant d'envoyer : un double appui n'envoie pas deux fois.
  const reserved = await db.query(`UPDATE drafts SET status = 'sending' WHERE id = $1 AND status = 'pending' RETURNING id`, [draftId]);
  if (reserved.length === 0) throw new MessagingError("Ce brouillon est déjà en cours d'envoi.");
  const body = finalContent ?? draft.content;
  try {
    await client.sendText(channel.room_id, body, `hemy-${draftId}-${randomUUID()}`);
  } catch (err) {
    await db.query(`UPDATE drafts SET status = 'pending' WHERE id = $1`, [draftId]); // rien n'est parti
    throw err;
  }
  const sent = await db.transaction(async (tx) => {
    await tx.query(`UPDATE drafts SET status = 'pending' WHERE id = $1`, [draftId]);
    return markDraftSent(tx, draftId, body);
  });
  return sent!;
}
