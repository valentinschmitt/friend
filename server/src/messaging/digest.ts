import type { Db } from "../db/client.js";
import { ingestNote, NoteProcessingError, type Extractor } from "../memory/notes.js";
import { getState, NETWORK_LABELS, NETWORKS } from "./sync.js";

/**
 * Hemy lit les conversations suivies et en range l'essentiel dans la mémoire, exactement
 * comme une note : la conversation devient une note (source : la messagerie), que l'extraction
 * transforme en faits, échanges et choses à suivre.
 */

interface PendingChannel {
  room_id: string;
  network: string;
  name: string | null;
  is_group: boolean;
  person_id: string | null;
  person_name: string | null;
}

interface MessageRow {
  event_id: string;
  sender_name: string | null;
  from_me: boolean;
  body: string;
  sent_at: Date | string;
}

export interface DigestOptions {
  timezone: string;
  /** On attend qu'une conversation se calme avant de la lire (minutes sans nouveau message). */
  quietMinutes?: number;
  /** …mais pas plus longtemps que ça (heures) : une conversation sans fin est lue quand même. */
  maxWaitHours?: number;
  maxChannels?: number;
  /** Ne plus commencer de lecture après cette heure (le temps d'exécution est limité sur Vercel). */
  deadline?: number;
  now?: Date;
}

export interface DigestResult {
  digested: number;
  failed: number;
  remaining: number;
}

function formatTime(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone,
  }).format(date);
}

/** La conversation mise en forme pour l'extraction. */
export function transcript(
  channel: PendingChannel,
  messages: MessageRow[],
  context: MessageRow[],
  opts: { timezone: string; userName: string },
): string {
  const label = NETWORK_LABELS[channel.network] ?? channel.network;
  const head = channel.is_group
    ? `Conversation de groupe ${label} « ${channel.name ?? "sans nom"} ».`
    : `Conversation ${label} entre ${opts.userName} et ${channel.person_name ?? channel.name ?? "un contact"}` +
      (channel.person_id ? ` (personne connue, id: ${channel.person_id}).` : ".");
  const line = (m: MessageRow) =>
    `[${formatTime(new Date(m.sent_at), opts.timezone)}] ${m.from_me ? "Moi" : (m.sender_name ?? "?")} : ${m.body.replace(/\s*\n\s*/g, " / ")}`;
  const parts = [head, ""];
  if (context.length) {
    parts.push("Messages précédents, déjà lus (pour le contexte seulement, n'en extrais rien) :", ...context.map(line), "");
  }
  parts.push("Nouveaux messages :", ...messages.map(line));
  return parts.join("\n");
}

/** Un seul passage de lecture à la fois (la tâche de fond et l'appli peuvent se croiser). */
async function acquireLock(db: Db, now: Date): Promise<boolean> {
  const until = new Date(now.getTime() + 10 * 60_000).toISOString();
  const rows = await db.query(
    `INSERT INTO messaging_state (key, value) VALUES ('digest_lock', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE messaging_state.value < $2
     RETURNING key`,
    [until, now.toISOString()],
  );
  return rows.length > 0;
}

async function releaseLock(db: Db): Promise<void> {
  await db.query(`DELETE FROM messaging_state WHERE key = 'digest_lock'`);
}

export async function digestChannels(
  db: Db,
  extract: Extractor,
  opts: DigestOptions & { userName: string },
): Promise<DigestResult> {
  const now = opts.now ?? new Date();
  const quiet = new Date(now.getTime() - (opts.quietMinutes ?? 45) * 60_000).toISOString();
  const tooOld = new Date(now.getTime() - (opts.maxWaitHours ?? 12) * 3_600_000).toISOString();
  const result: DigestResult = { digested: 0, failed: 0, remaining: 0 };
  if (!(await acquireLock(db, now))) return result;

  try {
    const pending = await db.query<PendingChannel>(
      `SELECT c.room_id, c.network, c.name, c.is_group, c.person_id, p.name AS person_name
       FROM channels c
       LEFT JOIN persons p ON p.id = c.person_id
       JOIN LATERAL (
         SELECT min(sent_at) AS first_at, max(sent_at) AS last_at
         FROM channel_messages m WHERE m.room_id = c.room_id AND NOT m.digested
       ) u ON u.first_at IS NOT NULL
       WHERE c.follow AND (u.last_at < $1 OR u.first_at < $2)
       ORDER BY u.first_at`,
      [quiet, tooOld],
    );
    const max = opts.maxChannels ?? 3;
    for (const [index, channel] of pending.entries()) {
      if (index >= max || (opts.deadline && Date.now() > opts.deadline)) {
        result.remaining = pending.length - index;
        break;
      }
      const messages = await db.query<MessageRow>(
        `SELECT event_id, sender_name, from_me, body, sent_at FROM channel_messages
         WHERE room_id = $1 AND NOT digested ORDER BY sent_at LIMIT 400`,
        [channel.room_id],
      );
      const context = (
        await db.query<MessageRow>(
          `SELECT event_id, sender_name, from_me, body, sent_at FROM channel_messages
           WHERE room_id = $1 AND digested AND sent_at <= $2 ORDER BY sent_at DESC LIMIT 8`,
          [channel.room_id, messages[0]!.sent_at],
        )
      ).reverse();
      const content = transcript(channel, messages, context, opts);
      const occurredAt = new Date(messages.at(-1)!.sent_at);

      let noteId: string;
      try {
        noteId = (await ingestNote(db, extract, { content, source: channel.network, occurredAt })).noteId;
        result.digested++;
      } catch (err) {
        if (!(err instanceof NoteProcessingError)) throw err;
        // La note est gardée en échec : on pourra la relancer, sans relire la conversation.
        console.error(`Lecture de la conversation ${channel.room_id} impossible :`, err.message);
        noteId = err.noteId;
        result.failed++;
      }
      await db.query(`UPDATE channel_messages SET digested = true, note_id = $2 WHERE event_id = ANY($1::text[])`, [
        messages.map((m) => m.event_id),
        noteId,
      ]);
    }
  } finally {
    await releaseLock(db);
  }
  return result;
}

/**
 * Fenêtre glissante : les messages et le texte des conversations lues sont effacés après
 * `retentionDays` jours. La mémoire (faits, échanges, choses à suivre) reste.
 */
export async function purgeOldMessages(db: Db, retentionDays: number, now = new Date()): Promise<{ messages: number; notes: number }> {
  const limit = new Date(now.getTime() - retentionDays * 86_400_000).toISOString();
  const messages = await db.query(`DELETE FROM channel_messages WHERE sent_at < $1 RETURNING event_id`, [limit]);
  const notes = await db.query(
    `UPDATE notes SET content = $3
     WHERE source = ANY($1::text[]) AND status = 'processed' AND occurred_at < $2 AND content <> $3
     RETURNING id`,
    [[...NETWORKS], limit, `[Conversation effacée après ${retentionDays} jours : la mémoire en a gardé l'essentiel.]`],
  );
  return { messages: messages.length, notes: notes.length };
}

/** Quand Hemy a lu les messageries pour la dernière fois, pour l'écran Réglages. */
export async function lastSyncedAt(db: Db): Promise<string | null> {
  return (await getState(db, "synced_at")) ?? null;
}
