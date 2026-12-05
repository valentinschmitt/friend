import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.js";
import { createApp } from "../src/http.js";
import { createDraft } from "../src/memory/drafts.js";
import { emptyExtraction } from "../src/memory/extraction.js";
import type { Extractor, ExtractorInput } from "../src/memory/notes.js";
import { digestChannels, purgeOldMessages } from "../src/messaging/digest.js";
import type { MatrixClient, MatrixEvent, SyncResponse } from "../src/messaging/matrix.js";
import { listChannels, sendDraft, updateChannel, type MessagingDeps } from "../src/messaging/service.js";
import { messageText, syncMessaging } from "../src/messaging/sync.js";
import { testDb } from "./helpers.js";

const ME = "@val:matrix.test";
const BOT = "@whatsappbot:matrix.test";
const LEA = "@whatsapp_33612345678:matrix.test";

const minutesAgo = (n: number) => Date.now() - n * 60_000;
let seq = 0;

function text(sender: string, body: string, ts: number, extra: Partial<MatrixEvent> = {}): MatrixEvent {
  return { type: "m.room.message", event_id: `$e${++seq}`, sender, origin_server_ts: ts, content: { msgtype: "m.text", body }, ...extra };
}

function bridgeState(channelId: string, roomType: string, protocol = "whatsapp"): MatrixEvent {
  return {
    type: "m.bridge",
    state_key: `fi.mau.${protocol}://${channelId}`,
    sender: BOT,
    content: { bridgebot: BOT, protocol: { id: protocol }, channel: { id: channelId }, "com.beeper.room_type": roomType },
  };
}

const nameState = (name: string): MatrixEvent => ({ type: "m.room.name", state_key: "", sender: BOT, content: { name } });

/** Faux serveur Matrix : des réponses de sync à la file, l'historique de chaque salon, les messages envoyés. */
class FakeMatrix implements MatrixClient {
  syncs: SyncResponse[] = [];
  history: Record<string, MatrixEvent[]> = {};
  sent: { roomId: string; body: string }[] = [];
  sinceSeen: (string | undefined)[] = [];
  failSend = false;
  async whoami() {
    return ME;
  }
  async sync({ since }: { since?: string }) {
    this.sinceSeen.push(since);
    return this.syncs.shift() ?? { next_batch: `${since ?? "s"}+` };
  }
  async messages(roomId: string) {
    // Du plus récent au plus ancien, comme /messages?dir=b.
    return { chunk: [...(this.history[roomId] ?? [])].reverse() };
  }
  async roomState() {
    return [];
  }
  async joinRoom() {}
  async sendText(roomId: string, body: string) {
    if (this.failSend) throw new Error("passerelle injoignable");
    this.sent.push({ roomId, body });
    return "$sent";
  }
}

let db: Db;
let matrix: FakeMatrix;
let extracted: ExtractorInput[];
let deps: MessagingDeps;

/** Fausse extraction : retient Léa (connue ou non) et un fait avec le texte reçu. */
const extract: Extractor = async (input) => {
  extracted.push(input);
  const known = input.context.people.find((p) => p.name === "Léa");
  return {
    ...emptyExtraction(),
    people: [{ ref: "p1", existing_id: known?.id ?? null, name: "Léa", aliases: [], relationship_to_me: null, circle: null, birthday: null }],
    facts: [{ person_ref: "p1", category: "projets", content: "Prépare un marathon", happened_on: null }],
  };
};

async function addPerson(name: string, handles: Record<string, string> = {}) {
  const [row] = await db.query<{ id: string }>(`INSERT INTO persons (name, handles) VALUES ($1, $2::jsonb) RETURNING id`, [
    name,
    JSON.stringify(handles),
  ]);
  return row!.id;
}

/** Première lecture : une conversation privée avec Léa, un groupe, un salon de gestion. */
function firstSync(): SyncResponse {
  return {
    next_batch: "s1",
    rooms: {
      join: {
        "!lea:matrix.test": {
          state: { events: [bridgeState("33612345678@s.whatsapp.net", "dm"), nameState("Léa Martin")] },
          timeline: { events: [text(LEA, "Coucou !", minutesAgo(600))] },
        },
        "!famille:matrix.test": {
          state: { events: [bridgeState("1203@g.us", "group"), nameState("Famille")] },
          timeline: { events: [] },
        },
        "!gestion:matrix.test": { state: { events: [] }, timeline: { events: [text(BOT, "Hello", minutesAgo(5))] } },
        "!status:matrix.test": { state: { events: [bridgeState("status@broadcast", "dm")] } },
      },
    },
  };
}

beforeEach(async () => {
  db = await testDb();
  matrix = new FakeMatrix();
  extracted = [];
  deps = { client: matrix, extract, userName: "Val", timezone: "Europe/Paris", retentionDays: 30 };
});
afterEach(async () => {
  await db.close();
});

describe("messageText", () => {
  it("met les médias en mots et ignore les notices de la passerelle", () => {
    const base = { type: "m.room.message", sender: LEA };
    expect(messageText({ ...base, content: { msgtype: "m.image", body: "IMG_1.jpg", filename: "IMG_1.jpg" } })).toBe("[photo]");
    expect(messageText({ ...base, content: { msgtype: "m.image", body: "La vue !", filename: "IMG_1.jpg" } })).toBe("[photo] La vue !");
    expect(messageText({ ...base, content: { msgtype: "m.audio", body: "a.ogg", filename: "a.ogg", "org.matrix.msc3245.voice": {} } })).toBe(
      "[message vocal]",
    );
    expect(messageText({ ...base, content: { msgtype: "m.notice", body: "Connecté" } })).toBeNull();
  });
});

describe("lecture des messageries", () => {
  it("découvre les conversations pontées sans lire les messages, et relie Léa par son numéro", async () => {
    const leaId = await addPerson("Léa", { whatsapp: "06 12 34 56 78" });
    matrix.syncs.push(firstSync());
    const result = await syncMessaging(db, matrix);
    expect(result).toMatchObject({ channels: 2, newChannels: 2, messages: 0 });

    const channels = await listChannels(db);
    expect(channels.map((c) => [c.name, c.network, c.is_group, c.follow])).toEqual([
      ["Léa Martin", "whatsapp", false, false],
      ["Famille", "whatsapp", true, false],
    ]);
    expect(channels[0]!.person_id).toBe(leaId);
    expect(channels[0]!.last_from_me).toBe(false);
    // Rien n'est gardé des conversations non suivies.
    expect(await db.query(`SELECT * FROM channel_messages`)).toEqual([]);

    // La lecture suivante repart de là où la précédente s'est arrêtée.
    await syncMessaging(db, matrix);
    expect(matrix.sinceSeen).toEqual([undefined, "s1"]);
  });

  it("relie par le nom quand il désigne une seule personne", async () => {
    await addPerson("Léa Martin");
    await addPerson("Famille");
    matrix.syncs.push(firstSync());
    await syncMessaging(db, matrix);
    const [lea, famille] = await listChannels(db);
    expect(lea!.person_name).toBe("Léa Martin");
    expect(famille!.person_id).toBeNull(); // un groupe n'est jamais relié à une fiche
  });

  it("suivre une conversation récupère les 14 derniers jours, puis les nouveaux messages", async () => {
    matrix.syncs.push(firstSync());
    await syncMessaging(db, matrix);
    const original = text(LEA, "Je me suis inscrite au marathon de Paris", minutesAgo(300));
    const bravo = text(ME, "Génial, bravo !", minutesAgo(290));
    matrix.history["!lea:matrix.test"] = [
      text(LEA, "Trop vieux", Date.now() - 20 * 86_400_000),
      original,
      bravo,
      text(BOT, "Bridge notice", minutesAgo(289), { content: { msgtype: "m.notice", body: "x" } }),
      text(LEA, "* correction", minutesAgo(288), {
        content: {
          msgtype: "m.text",
          body: "* corr",
          "m.new_content": { msgtype: "m.text", body: "Je me suis inscrite au marathon de Paris en avril" },
          "m.relates_to": { rel_type: "m.replace", event_id: original.event_id },
        },
      }),
    ];
    const channel = await updateChannel(db, deps, "!lea:matrix.test", { follow: true });
    expect(channel.follow).toBe(true);
    expect(channel.pending_messages).toBe(2);
    const stored = await db.query<{ body: string; from_me: boolean; sender_name: string | null }>(
      `SELECT body, from_me, sender_name FROM channel_messages ORDER BY sent_at`,
    );
    expect(stored).toEqual([
      { body: "Je me suis inscrite au marathon de Paris en avril", from_me: false, sender_name: "Léa Martin" },
      { body: "Génial, bravo !", from_me: true, sender_name: null },
    ]);

    // Nouveaux messages : gardés pour Léa (suivie), pas pour le groupe ; une suppression est appliquée.
    const later = text(LEA, "Tu viendras m'encourager ?", minutesAgo(10));
    matrix.syncs.push({
      next_batch: "s2",
      rooms: {
        join: {
          "!lea:matrix.test": {
            timeline: {
              events: [later, { type: "m.room.redaction", sender: ME, redacts: bravo.event_id, content: {} }],
            },
          },
          "!famille:matrix.test": { timeline: { events: [text("@whatsapp_1:matrix.test", "Dîner dimanche ?", minutesAgo(5))] } },
        },
      },
    });
    const result = await syncMessaging(db, matrix);
    expect(result.messages).toBe(1);
    const [lea, famille] = await listChannels(db);
    expect(lea!.pending_messages).toBe(2); // + le nouveau, − celui qui a été supprimé
    expect(famille!.last_message_at).not.toBeNull();
    expect(famille!.pending_messages).toBe(0);

    // Ne plus suivre efface les messages gardés.
    await updateChannel(db, deps, "!lea:matrix.test", { follow: false });
    expect(await db.query(`SELECT * FROM channel_messages`)).toEqual([]);
  });
});

describe("Hemy lit les conversations suivies", () => {
  async function followLea(messages: MatrixEvent[]) {
    matrix.syncs.push(firstSync());
    await syncMessaging(db, matrix);
    matrix.history["!lea:matrix.test"] = messages;
    await updateChannel(db, deps, "!lea:matrix.test", { follow: true });
  }

  it("attend que la conversation se calme, puis en fait une note rangée dans la mémoire", async () => {
    const leaId = await addPerson("Léa");
    await db.query(`UPDATE persons SET name = 'Léa' WHERE id = $1`, [leaId]);
    await followLea([text(LEA, "Je cours le marathon en avril", minutesAgo(20)), text(ME, "Trop bien", minutesAgo(19))]);
    await updateChannel(db, deps, "!lea:matrix.test", { person_id: leaId });

    // Trop récent : on attend.
    expect(await digestChannels(db, extract, { userName: "Val", timezone: "Europe/Paris" })).toMatchObject({ digested: 0 });

    const result = await digestChannels(db, extract, { userName: "Val", timezone: "Europe/Paris", quietMinutes: 10 });
    expect(result).toMatchObject({ digested: 1, failed: 0 });
    const transcript = extracted[0]!.content;
    expect(transcript).toContain(`Conversation WhatsApp entre Val et Léa (personne connue, id: ${leaId}).`);
    expect(transcript).toMatch(/\] Léa Martin : Je cours le marathon en avril/);
    expect(transcript).toMatch(/\] Moi : Trop bien/);

    const [note] = await db.query<{ source: string; status: string }>(`SELECT source, status FROM notes`);
    expect(note).toEqual({ source: "whatsapp", status: "processed" });
    const facts = await db.query<{ content: string }>(`SELECT content FROM facts WHERE person_id = $1`, [leaId]);
    expect(facts.map((f) => f.content)).toEqual(["Prépare un marathon"]);

    // Déjà lu : rien de plus au passage suivant, et le WhatsApp de Léa est retenu sur sa fiche.
    expect(await digestChannels(db, extract, { userName: "Val", timezone: "Europe/Paris", quietMinutes: 0 })).toMatchObject({ digested: 0 });
    const [person] = await db.query<{ handles: Record<string, string> }>(`SELECT handles FROM persons WHERE id = $1`, [leaId]);
    expect(person!.handles.whatsapp).toBe("+33612345678");
  });

  it("complète aussi le WhatsApp d'une fiche reliée automatiquement", async () => {
    const leaId = await addPerson("Léa Martin");
    matrix.syncs.push(firstSync());
    await syncMessaging(db, matrix);
    const [person] = await db.query<{ handles: Record<string, string> }>(`SELECT handles FROM persons WHERE id = $1`, [leaId]);
    expect(person!.handles).toEqual({ whatsapp: "+33612345678" });
  });

  it("donne les messages déjà lus comme contexte, et garde la conversation si l'analyse échoue", async () => {
    await followLea([text(LEA, "Premier", minutesAgo(200))]);
    await digestChannels(db, extract, { userName: "Val", timezone: "Europe/Paris" });
    matrix.syncs.push({ next_batch: "s2", rooms: { join: { "!lea:matrix.test": { timeline: { events: [text(LEA, "Second", minutesAgo(100))] } } } } });
    await syncMessaging(db, matrix);

    const failing: Extractor = async () => {
      throw new Error("Claude indisponible");
    };
    const result = await digestChannels(db, failing, { userName: "Val", timezone: "Europe/Paris" });
    expect(result).toMatchObject({ digested: 0, failed: 1 });
    const notes = await db.query<{ content: string; status: string }>(`SELECT content, status FROM notes ORDER BY created_at`);
    expect(notes[1]!.status).toBe("failed");
    expect(notes[1]!.content).toContain("déjà lus (pour le contexte seulement");
    expect(notes[1]!.content).toMatch(/Premier[\s\S]*Nouveaux messages :[\s\S]*Second/);
    // La note en échec peut être relancée ; la conversation n'est pas relue en boucle.
    expect(await digestChannels(db, extract, { userName: "Val", timezone: "Europe/Paris" })).toMatchObject({ digested: 0, failed: 0 });
  });

  it("efface les messages et le texte des conversations au-delà de la fenêtre", async () => {
    await followLea([text(LEA, "Vieux message", Date.now() - 40 * 86_400_000 + 3_600_000)]);
    // Le message a 40 jours : il n'a pas été récupéré (fenêtre de 14 jours au suivi).
    expect(await db.query(`SELECT * FROM channel_messages`)).toEqual([]);

    await db.query(
      `INSERT INTO channel_messages (event_id, room_id, from_me, body, sent_at, digested) VALUES ('$old', '!lea:matrix.test', false, 'x', now() - interval '40 days', true)`,
    );
    await db.query(`INSERT INTO notes (source, content, occurred_at, status) VALUES ('whatsapp', 'Léa : secret', now() - interval '40 days', 'processed')`);
    await db.query(`INSERT INTO notes (source, content, occurred_at, status) VALUES ('voice', 'Ma note à moi', now() - interval '40 days', 'processed')`);
    expect(await purgeOldMessages(db, 30)).toEqual({ messages: 1, notes: 1 });
    const notes = await db.query<{ source: string; content: string }>(`SELECT source, content FROM notes ORDER BY source`);
    expect(notes[0]!.content).toBe("Ma note à moi");
    expect(notes[1]!.content).toMatch(/^\[Conversation effacée après 30 jours/);
  });
});

describe("envoyer un brouillon par la passerelle", () => {
  it("envoie dans la conversation privée reliée, et une seule fois", async () => {
    const leaId = await addPerson("Léa Martin");
    matrix.syncs.push(firstSync());
    await syncMessaging(db, matrix);
    const draft = await createDraft(db, { personId: leaId, channel: "whatsapp", content: "Bravo pour le marathon !", rationale: null, conversationId: null });
    expect(draft.bridged).toBe(true);
    const sms = await createDraft(db, { personId: leaId, channel: "sms", content: "Coucou", rationale: null, conversationId: null });
    expect(sms.bridged).toBe(false);

    matrix.failSend = true;
    await expect(sendDraft(db, deps, draft.id)).rejects.toThrow("passerelle injoignable");
    const [still] = await db.query<{ status: string }>(`SELECT status FROM drafts WHERE id = $1`, [draft.id]);
    expect(still!.status).toBe("pending");

    matrix.failSend = false;
    const sent = await sendDraft(db, deps, draft.id, "Bravo Léa !");
    expect(sent.status).toBe("sent");
    expect(matrix.sent).toEqual([{ roomId: "!lea:matrix.test", body: "Bravo Léa !" }]);
    await expect(sendDraft(db, deps, draft.id)).rejects.toThrow("déjà été envoyé");
    await expect(sendDraft(db, deps, sms.id)).rejects.toThrow("Aucune conversation reliée");
  });
});

describe("API des messageries", () => {
  const TOKEN = "jeton-de-test-assez-long";
  const noReview = async () => ({ intro: "", gestures: [] });
  const noChat = async () => "";
  const appWith = (messaging?: MessagingDeps) =>
    createApp({ db, extract, hemy: noChat, review: noReview, apiToken: TOKEN, cronSecret: "secret-cron", timezone: "Europe/Paris", messaging });
  const call = (app: ReturnType<typeof appWith>, path: string, init: RequestInit = {}) =>
    app.request(`/api${path}`, { ...init, headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` } });

  it("dit quand les messageries ne sont pas branchées", async () => {
    const app = appWith();
    expect(await (await call(app, "/messaging")).json()).toEqual({ enabled: false, channels: [] });
    expect((await call(app, "/messaging/sync", { method: "POST" })).status).toBe(503);
    expect((await app.request("/cron/messaging", { headers: { authorization: "Bearer secret-cron" } })).status).toBe(503);
  });

  it("liste, suit et lit les conversations ; la tâche de fond est protégée", async () => {
    const app = appWith(deps);
    matrix.syncs.push(firstSync());
    const synced = (await (await call(app, "/messaging/sync", { method: "POST" })).json()) as { channels: { room_id: string }[] };
    expect(synced.channels).toHaveLength(2);

    const status = (await (await call(app, "/messaging")).json()) as { enabled: boolean; user_id: string; synced_at: string | null };
    expect(status).toMatchObject({ enabled: true, user_id: ME });
    expect(status.synced_at).not.toBeNull();

    matrix.history["!lea:matrix.test"] = [text(LEA, "Salut", minutesAgo(120))];
    const res = await call(app, `/messaging/channels/${encodeURIComponent("!lea:matrix.test")}`, {
      method: "PATCH",
      body: JSON.stringify({ follow: true }),
    });
    expect(await res.json()).toMatchObject({ follow: true, pending_messages: 1 });
    expect(
      (await call(app, `/messaging/channels/${encodeURIComponent("!famille:matrix.test")}`, {
        method: "PATCH",
        body: JSON.stringify({ person_id: await addPerson("Papa") }),
      })).status,
    ).toBe(409);

    expect((await app.request("/cron/messaging")).status).toBe(401);
    const cron = await app.request("/cron/messaging", { headers: { authorization: "Bearer secret-cron" } });
    expect(await cron.json()).toMatchObject({ digest: { digested: 1 } });
  });
});
