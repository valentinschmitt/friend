import type { Db, Queryable } from "../db/client.js";
import type { JoinedRoomSync, MatrixClient, MatrixEvent } from "./matrix.js";

/**
 * Lecture des messageries : le serveur Matrix reçoit tout ce que les passerelles
 * reflètent ; Hemy en garde la liste des conversations et, pour celles que tu suis
 * (et seulement elles), les messages récents.
 */

export const NETWORKS = ["whatsapp", "sms", "telegram", "instagram", "messenger"] as const;
export type Network = (typeof NETWORKS)[number];

export const NETWORK_LABELS: Record<string, string> = {
  whatsapp: "WhatsApp",
  sms: "SMS",
  telegram: "Telegram",
  instagram: "Instagram",
  messenger: "Messenger",
};

/** L'identifiant de protocole annoncé par la passerelle → le nom de messagerie utilisé par Hemy. */
export function networkFromProtocol(protocolId: string): string {
  const id = protocolId.toLowerCase();
  if (id.includes("whatsapp")) return "whatsapp";
  if (id.includes("gmessages") || id === "sms" || id.includes("googlemessages")) return "sms";
  if (id.includes("telegram")) return "telegram";
  if (id.includes("instagram")) return "instagram";
  if (id.includes("facebook") || id.includes("messenger") || id === "meta") return "messenger";
  return id;
}

const BRIDGE_STATE = ["m.bridge", "uk.half-shot.bridge"];
const MESSAGE_TYPES = ["m.room.message", "m.room.redaction"];

/** Les comptes des passerelles qui t'invitent dans leurs salons. */
const BRIDGE_BOT = /^@(whatsapp|gmessages|facebook|instagram|messenger|meta|telegram)bot:/;

/** Ce qu'on demande au serveur : l'état utile des salons et les messages, rien d'autre. */
function syncFilter(timelineLimit: number) {
  return {
    presence: { not_types: ["*"] },
    account_data: { not_types: ["*"] },
    room: {
      ephemeral: { not_types: ["*"] },
      account_data: { not_types: ["*"] },
      state: { types: [...BRIDGE_STATE, "m.room.name", "m.room.member"], lazy_load_members: true },
      timeline: { types: [...MESSAGE_TYPES, ...BRIDGE_STATE, "m.room.name", "m.room.member"], limit: timelineLimit },
    },
  };
}

const MESSAGES_FILTER = { types: MESSAGE_TYPES };

/** Le texte d'un message, tel qu'on le montre à Hemy. null : rien d'utile (réaction, notice de la passerelle…). */
export function messageText(event: MatrixEvent): string | null {
  if (event.type !== "m.room.message") return null;
  const c = event.content;
  const body = typeof c.body === "string" ? c.body.trim() : "";
  const filename = typeof c.filename === "string" ? c.filename : undefined;
  // Pour un média, `body` est la légende s'il diffère du nom de fichier.
  const caption = filename !== undefined && body !== filename ? body : "";
  const media = (label: string) => (caption ? `[${label}] ${caption}` : `[${label}]`);
  switch (c.msgtype) {
    case "m.text":
    case "m.emote":
      return body || null;
    case "m.image":
      return media("photo");
    case "m.video":
      return media("vidéo");
    case "m.audio":
      return media("org.matrix.msc3245.voice" in c ? "message vocal" : "audio");
    case "m.file":
      return media("fichier");
    case "m.location":
      return "[position]";
    default:
      return null; // m.notice : messages automatiques de la passerelle
  }
}

interface BridgeInfo {
  bridgebot?: string;
  protocol?: { id?: string };
  channel?: { id?: string; displayname?: string };
  "com.beeper.room_type"?: string;
}

interface ChannelRow {
  room_id: string;
  network: string;
  follow: boolean;
  person_id: string | null;
  is_group: boolean;
}

export async function getState(db: Queryable, key: string): Promise<string | undefined> {
  const [row] = await db.query<{ value: string }>(`SELECT value FROM messaging_state WHERE key = $1`, [key]);
  return row?.value;
}

export async function setState(db: Queryable, key: string, value: string): Promise<void> {
  await db.query(
    `INSERT INTO messaging_state (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, value],
  );
}

const digits = (value: string) => value.replace(/\D/g, "");

/**
 * Relie une conversation privée à une fiche : par le numéro de téléphone si la messagerie
 * le donne (WhatsApp), sinon par le nom, s'il désigne une seule personne.
 */
async function guessPerson(db: Queryable, channel: { name: string | null; remoteId: string | null }): Promise<string | null> {
  const phone = channel.remoteId?.match(/^(\d{8,15})@s\.whatsapp\.net$/)?.[1];
  if (phone) {
    const people = await db.query<{ id: string; handles: Record<string, string> }>(
      `SELECT id, handles FROM persons WHERE handles ?| array['phone', 'whatsapp']`,
    );
    const matches = people.filter((p) =>
      [p.handles.phone, p.handles.whatsapp].some((h) => h && digits(h).length >= 8 && phone.endsWith(digits(h).slice(-9))),
    );
    if (matches.length === 1) return matches[0]!.id;
  }
  const name = channel.name?.trim();
  if (!name) return null;
  const byName = await db.query<{ id: string }>(
    `SELECT id FROM persons WHERE lower(name) = lower($1) OR EXISTS (SELECT 1 FROM unnest(aliases) a WHERE lower(a) = lower($1))`,
    [name],
  );
  return byName.length === 1 ? byName[0]!.id : null;
}

/** Un numéro WhatsApp connu par la passerelle complète la fiche, pour le bouton Envoyer. */
export async function rememberHandle(db: Queryable, roomId: string, personId: string): Promise<void> {
  const [row] = await db.query<{ network: string; remote_id: string | null }>(
    `SELECT network, remote_id FROM channels WHERE room_id = $1`,
    [roomId],
  );
  const phone = row?.network === "whatsapp" ? row.remote_id?.match(/^(\d{8,15})@s\.whatsapp\.net$/)?.[1] : undefined;
  if (!phone) return;
  await db.query(
    `UPDATE persons SET handles = handles || jsonb_build_object('whatsapp', $2::text), updated_at = now()
     WHERE id = $1 AND NOT handles ? 'whatsapp'`,
    [personId, `+${phone}`],
  );
}

export interface SyncResult {
  channels: number;
  newChannels: number;
  messages: number;
}

/**
 * Lit ce qui est arrivé depuis la dernière fois. La première fois, seulement la liste des
 * conversations : les messages d'une conversation sont récupérés quand tu choisis de la suivre.
 */
export async function syncMessaging(db: Db, client: MatrixClient): Promise<SyncResult> {
  const me = await client.whoami();
  const since = await getState(db, "next_batch");
  const sync = await client.sync({ since, filter: syncFilter(since ? 100 : 1) });
  const result: SyncResult = { channels: 0, newChannels: 0, messages: 0 };

  // Les passerelles t'invitent dans chaque nouvelle conversation (sans double puppeting) : on accepte.
  for (const [roomId, invite] of Object.entries(sync.rooms?.invite ?? {})) {
    const inviter = invite.invite_state?.events?.find((e) => e.type === "m.room.member" && e.state_key === me)?.sender;
    if (inviter && BRIDGE_BOT.test(inviter)) await client.joinRoom(roomId).catch(() => undefined);
  }

  for (const [roomId, room] of Object.entries(sync.rooms?.join ?? {})) {
    const channel = await upsertChannel(db, roomId, room, me);
    if (!channel) continue;
    result.channels++;
    if (channel.created) result.newChannels++;
    if (!channel.follow) continue;
    const events = room.timeline?.events ?? [];
    result.messages += await storeMessages(db, roomId, events, me);
    // Trop de messages depuis la dernière lecture : on remonte le trou.
    if (since && room.timeline?.limited && room.timeline.prev_batch) {
      result.messages += await backfill(db, client, roomId, me, { from: room.timeline.prev_batch, maxPages: 3 });
    }
  }

  await setState(db, "next_batch", sync.next_batch);
  return result;
}

/** Crée ou met à jour la conversation. Renvoie null pour un salon qui n'est pas une conversation pontée. */
async function upsertChannel(
  db: Queryable,
  roomId: string,
  room: JoinedRoomSync,
  me: string,
): Promise<(ChannelRow & { created: boolean }) | null> {
  const timeline = room.timeline?.events ?? [];
  const state = [...(room.state?.events ?? []), ...timeline.filter((e) => e.state_key !== undefined)];
  const bridge = state.findLast((e) => BRIDGE_STATE.includes(e.type))?.content as BridgeInfo | undefined;
  const name = state.findLast((e) => e.type === "m.room.name")?.content.name;

  const [existing] = await db.query<ChannelRow>(
    `SELECT room_id, network, follow, person_id, is_group FROM channels WHERE room_id = $1`,
    [roomId],
  );
  if (!existing && !bridge?.protocol?.id) return null; // salon de gestion, espace, autre chose
  const roomType = bridge?.["com.beeper.room_type"];
  if (roomType === "space" || bridge?.channel?.id === "status@broadcast") return null;

  const messages = timeline.filter((e) => e.type === "m.room.message" && e.origin_server_ts && e.sender !== bridge?.bridgebot);
  const last = messages.at(-1);
  const lastAt = last?.origin_server_ts ? new Date(last.origin_server_ts).toISOString() : null;

  if (existing) {
    await db.query(
      `UPDATE channels SET
         name = COALESCE($2, name),
         last_message_at = CASE WHEN $3::timestamptz > last_message_at OR last_message_at IS NULL THEN $3::timestamptz ELSE last_message_at END,
         last_from_me = CASE WHEN $3::timestamptz > last_message_at OR last_message_at IS NULL THEN $4 ELSE last_from_me END,
         updated_at = now()
       WHERE room_id = $1`,
      [roomId, typeof name === "string" ? name : null, lastAt, last ? last.sender === me : null],
    );
    return { ...existing, created: false };
  }

  const network = networkFromProtocol(bridge!.protocol!.id!);
  const memberCount = room.summary?.["m.joined_member_count"];
  const isGroup = roomType ? roomType !== "dm" : memberCount !== undefined && memberCount > 3;
  const displayName = (typeof name === "string" && name) || bridge?.channel?.displayname || null;
  const remoteId = bridge?.channel?.id ?? null;
  const personId = isGroup ? null : await guessPerson(db, { name: displayName, remoteId });
  await db.query(
    `INSERT INTO channels (room_id, network, remote_id, name, is_group, person_id, last_message_at, last_from_me)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (room_id) DO NOTHING`,
    [roomId, network, remoteId, displayName, isGroup, personId, lastAt, last ? last.sender === me : null],
  );
  if (personId) await rememberHandle(db, roomId, personId);
  return { room_id: roomId, network, follow: false, person_id: personId, is_group: isGroup, created: true };
}

/** Enregistre les messages (y compris les corrections et suppressions). Renvoie le nombre de nouveaux. */
async function storeMessages(db: Queryable, roomId: string, events: MatrixEvent[], me: string): Promise<number> {
  let added = 0;
  for (const event of events) {
    if (event.type === "m.room.redaction") {
      const target = event.redacts ?? (event.content.redacts as string | undefined);
      if (target) await db.query(`DELETE FROM channel_messages WHERE event_id = $1`, [target]);
      continue;
    }
    if (!event.event_id || !event.origin_server_ts || event.sender.match(BRIDGE_BOT)) continue;
    const relation = event.content["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined;
    if (relation?.rel_type === "m.replace") {
      const replacement = event.content["m.new_content"] as MatrixEvent["content"] | undefined;
      const text = replacement && messageText({ ...event, content: replacement });
      if (text && relation.event_id) {
        await db.query(`UPDATE channel_messages SET body = $2 WHERE event_id = $1`, [relation.event_id, text]);
      }
      continue;
    }
    const text = messageText(event);
    if (!text) continue;
    const fromMe = event.sender === me;
    const senderName = fromMe ? null : await senderDisplayName(db, roomId, event);
    const rows = await db.query(
      `INSERT INTO channel_messages (event_id, room_id, sender_name, from_me, body, sent_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [event.event_id, roomId, senderName, fromMe, text, new Date(event.origin_server_ts).toISOString()],
    );
    added += rows.length;
  }
  return added;
}

/** Le nom de l'expéditeur : celui que la passerelle lui donne, sans le suffixe « (WA) ». */
async function senderDisplayName(db: Queryable, roomId: string, event: MatrixEvent): Promise<string> {
  const fromEvent = (event.unsigned?.["m.member_displayname"] ?? event.content["com.beeper.sender_name"]) as string | undefined;
  if (fromEvent) return fromEvent.replace(/\s*\((WA|SMS|TG|IG|FB)\)$/, "");
  const [channel] = await db.query<{ name: string | null; is_group: boolean }>(
    `SELECT name, is_group FROM channels WHERE room_id = $1`,
    [roomId],
  );
  // Dans une conversation privée, l'autre personne porte le nom de la conversation.
  if (channel && !channel.is_group && channel.name) return channel.name;
  return event.sender.replace(/^@([^:]+):.*$/, "$1");
}

/**
 * Récupère les messages plus anciens d'une conversation, du plus récent au plus ancien, et
 * s'arrête à ce qui est déjà connu, à `sinceDate`, ou après `maxPages` pages.
 */
async function backfill(
  db: Queryable,
  client: MatrixClient,
  roomId: string,
  me: string,
  opts: { from?: string; maxPages: number; sinceDate?: Date },
): Promise<number> {
  let from = opts.from;
  let added = 0;
  for (let page = 0; page < opts.maxPages; page++) {
    const res = await client.messages(roomId, { from, limit: 100, filter: MESSAGES_FILTER });
    const events = res.chunk.filter((e) => !opts.sinceDate || (e.origin_server_ts ?? 0) >= opts.sinceDate.getTime());
    const known = events.length
      ? await db.query<{ event_id: string }>(`SELECT event_id FROM channel_messages WHERE event_id = ANY($1::text[])`, [
          events.map((e) => e.event_id).filter(Boolean),
        ])
      : [];
    // Les corrections doivent passer après le message corrigé : ordre chronologique.
    added += await storeMessages(db, roomId, [...events].reverse(), me);
    const reachedOld = events.length < res.chunk.length;
    if (known.length > 0 || reachedOld || !res.end || res.chunk.length === 0) break;
    from = res.end;
  }
  return added;
}

/**
 * Suivre une conversation : Hemy lira désormais ses messages. On récupère d'emblée les
 * `historyDays` derniers jours, qu'il lira au prochain passage.
 */
export async function setFollow(db: Db, client: MatrixClient | undefined, roomId: string, follow: boolean, historyDays = 14) {
  await db.query(`UPDATE channels SET follow = $2, updated_at = now() WHERE room_id = $1`, [roomId, follow]);
  if (!follow) {
    // Ne plus suivre : on ne garde pas les messages qui n'ont pas encore été lus.
    await db.query(`DELETE FROM channel_messages WHERE room_id = $1`, [roomId]);
    return 0;
  }
  if (!client) return 0;
  const me = await client.whoami();
  return backfill(db, client, roomId, me, { maxPages: 3, sinceDate: new Date(Date.now() - historyDays * 86_400_000) });
}
