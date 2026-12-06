import Anthropic from "@anthropic-ai/sdk";
import { Hono, type Context } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { RefusalError } from "./llm/client.js";
import type { HemyChat } from "./llm/hemy.js";
import { buildHemyTools, type TurnState } from "./llm/tools.js";
import { appendExchange, ensureConversation, historyForModel, listConversations, listMessages } from "./memory/conversations.js";
import { isoDate, longFrenchDate } from "./memory/dates.js";
import { discardDraft, listDrafts, markDraftSent } from "./memory/drafts.js";
import { ingestNote, NoteProcessingError, processNote, type Extractor } from "./memory/notes.js";
import { getPerson, getUpcoming, listPeople } from "./memory/queries.js";
import { ensureReview, getReview, reviewTeasers, type Reviewer } from "./memory/reviews.js";
import { MatrixError } from "./messaging/matrix.js";
import {
  listChannels,
  MessagingError,
  messagingStatus,
  runMessaging,
  sendDraft,
  updateChannel,
  type MessagingDeps,
} from "./messaging/service.js";
import { dictationWords, listVocabulary, setVocabulary } from "./memory/vocabulary.js";

export interface AppDeps {
  db: Db;
  extract: Extractor;
  hemy: HemyChat;
  review: Reviewer;
  apiToken: string;
  /** Secret envoyé par la tâche planifiée de Vercel (variable CRON_SECRET). */
  cronSecret?: string;
  timezone: string;
  /** Les messageries via Matrix. Absent ou sans client : désactivées. */
  messaging?: MessagingDeps;
}

/** Laisse de la marge avant la limite de durée d'une fonction Vercel (300 s). */
const DIGEST_BUDGET_MS = 150_000;

const UUID = z.uuid();

/** Message d'erreur lisible pour l'appli, sans fuite de détails techniques inutiles. */
function errorMessage(err: unknown): string {
  if (err instanceof RefusalError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "Clé API Anthropic invalide ou absente (voir server/.env).";
  if (err instanceof Anthropic.RateLimitError) return "Trop de requêtes vers Claude, réessaie dans un instant.";
  if (err instanceof Anthropic.APIError) return `Erreur de l'API Claude (${err.status ?? "réseau"}).`;
  if (err instanceof NoteProcessingError) return `La note est gardée mais n'a pas pu être analysée : ${err.message}`;
  if (err instanceof MatrixError && err.status !== 401) return `Messageries : ${err.message}`;
  return err instanceof Error ? err.message : "Erreur inconnue";
}

async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T> | Response> {
  const body = await c.req.json().catch(() => undefined);
  const parsed = schema.safeParse(body);
  if (!parsed.success) return c.json({ error: "Requête invalide", details: z.prettifyError(parsed.error) }, 400);
  return parsed.data;
}

export function createApp(deps: AppDeps) {
  const { db } = deps;
  const today = () => isoDate(new Date(), deps.timezone);
  const prepareReview = (refresh = false) =>
    ensureReview(db, deps.review, { day: today(), dayLong: longFrenchDate(new Date(), deps.timezone), refresh });
  const messaging: MessagingDeps = deps.messaging ?? {
    extract: deps.extract,
    userName: "moi",
    timezone: deps.timezone,
    retentionDays: 30,
  };
  const app = new Hono();
  const cronAllowed = (c: Context) =>
    [deps.cronSecret, deps.apiToken]
      .filter(Boolean)
      .map((t) => `Bearer ${t}`)
      .includes(c.req.header("authorization") ?? "");

  /** Lit les messageries sans faire échouer l'appelant : elles sont un plus, pas un prérequis. */
  const readMessaging = async () => {
    if (!messaging.client) return null;
    try {
      const run = await runMessaging(db, messaging, { deadline: Date.now() + DIGEST_BUDGET_MS });
      console.log(
        `Messageries : ${run.sync.messages} message(s) reçu(s), ${run.digest.digested} conversation(s) lue(s)` +
          (run.digest.failed ? `, ${run.digest.failed} en échec` : "") +
          (run.digest.remaining ? `, ${run.digest.remaining} pour la prochaine fois` : ""),
      );
      return run;
    } catch (err) {
      console.error("Lecture des messageries impossible :", err);
      return { error: errorMessage(err) };
    }
  };

  app.get("/health", (c) => c.json({ ok: true }));

  // Appelée toutes les 15 minutes par le serveur des passerelles (bridges/, service ticker).
  app.get("/cron/messaging", async (c) => {
    if (!cronAllowed(c)) return c.json({ error: "Non autorisé" }, 401);
    if (!messaging.client) return c.json({ error: "Messageries non branchées (MATRIX_HOMESERVER_URL)." }, 503);
    const run = await readMessaging();
    return run && "error" in run ? c.json(run, 502) : c.json(run);
  });

  // Tâche planifiée (vercel.json) : prépare la revue du matin pendant la nuit, pour qu'elle
  // soit prête quand la notification tombe. Ne renvoie pas son contenu.
  app.get("/cron/morning-review", async (c) => {
    if (!cronAllowed(c)) return c.json({ error: "Non autorisé" }, 401);
    // D'abord les dernières conversations, pour que la revue en tienne compte.
    await readMessaging();
    try {
      const review = await prepareReview();
      console.log(`Revue du ${review.day} prête : ${review.items.length} geste(s)`);
      return c.json({ day: review.day, gestures: review.items.length });
    } catch (err) {
      console.error("Revue du matin impossible :", err);
      return c.json({ error: errorMessage(err) }, 502);
    }
  });

  const api = new Hono();
  api.use("*", bearerAuth({ token: deps.apiToken }));
  api.use("*", async (c, next) => {
    const started = Date.now();
    await next();
    if (c.req.method !== "GET") console.log(`${c.req.method} ${c.req.path} → ${c.res.status} en ${Date.now() - started} ms`);
  });

  api.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse(); // ex. 401 du contrôle de jeton
    if (err instanceof MessagingError) return c.json({ error: err.message }, err.status);
    console.error(err);
    return c.json({ error: errorMessage(err), noteId: err instanceof NoteProcessingError ? err.noteId : undefined }, 502);
  });

  // ── Notes : ce que tu dictes ou écris ────────────────────────────────────
  api.post("/notes", async (c) => {
    const body = await readJson(
      c,
      z.object({
        content: z.string().trim().min(1),
        source: z.enum(["voice", "text"]).default("text"),
        occurred_at: z.iso.datetime({ offset: true }).optional(),
      }),
    );
    if (body instanceof Response) return body;
    const result = await ingestNote(db, deps.extract, {
      content: body.content,
      source: body.source,
      occurredAt: body.occurred_at ? new Date(body.occurred_at) : undefined,
    });
    return c.json(result, 201);
  });

  api.post("/notes/:id/retry", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    return c.json(await processNote(db, deps.extract, id));
  });

  api.get("/notes", async (c) => {
    const notes = await db.query(
      `SELECT id, source, content, occurred_at, status, error, created_at FROM notes ORDER BY occurred_at DESC LIMIT 100`,
    );
    return c.json(notes);
  });

  // ── Personnes ────────────────────────────────────────────────────────────
  api.get("/people", async (c) => {
    const sort = c.req.query("sort");
    return c.json(
      await listPeople(db, { sort: sort === "name" || sort === "last_contact" ? sort : "circle" }),
    );
  });

  api.get("/people/:id", async (c) => {
    const id = c.req.param("id");
    const person = UUID.safeParse(id).success ? await getPerson(db, id) : null;
    return person ? c.json(person) : c.json({ error: "Personne introuvable" }, 404);
  });

  api.patch("/people/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    const body = await readJson(
      c,
      z.object({
        name: z.string().trim().min(1).optional(),
        relationship: z.string().trim().nullable().optional(),
        circle: z.number().int().min(1).max(5).nullable().optional(),
        birthday: z.string().regex(/^(\d{4}-)?\d{2}-\d{2}$/).nullable().optional(),
        handles: z
          .object({
            phone: z.string(),
            whatsapp: z.string(),
            telegram: z.string(),
            instagram: z.string(),
            messenger: z.string(),
          })
          .partial()
          .optional(),
      }),
    );
    if (body instanceof Response) return body;
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const key of ["name", "relationship", "circle", "birthday"] as const) {
      if (body[key] !== undefined) {
        params.push(body[key]);
        sets.push(`${key} = $${params.length}`);
      }
    }
    if (body.handles) {
      // On retire les champs vides pour pouvoir effacer un identifiant.
      const handles = Object.fromEntries(Object.entries(body.handles).filter(([, v]) => v.trim() !== ""));
      params.push(JSON.stringify(handles));
      sets.push(`handles = $${params.length}::jsonb`);
    }
    if (sets.length > 0) {
      await db.query(`UPDATE persons SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, params);
    }
    const person = await getPerson(db, id);
    return person ? c.json(person) : c.json({ error: "Personne introuvable" }, 404);
  });

  api.delete("/people/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    await db.query(`DELETE FROM persons WHERE id = $1`, [id]);
    return c.body(null, 204);
  });

  api.get("/upcoming", async (c) => {
    const days = Number(c.req.query("days") ?? 14);
    return c.json(await getUpcoming(db, today(), Number.isFinite(days) ? Math.min(Math.max(days, 1), 365) : 14));
  });

  // ── Dictée : les mots à bien reconnaître ─────────────────────────────────
  /** `words` : le lexique saisi dans les réglages ; `names` : les noms et surnoms du cercle. */
  api.get("/vocabulary", async (c) => c.json(await dictationWords(db)));

  api.put("/vocabulary", async (c) => {
    const body = await readJson(c, z.object({ words: z.array(z.string().max(80)).max(500) }));
    if (body instanceof Response) return body;
    return c.json({ words: await setVocabulary(db, body.words) });
  });

  // ── Discussion avec Hemy ─────────────────────────────────────────────────
  api.post("/chat", async (c) => {
    const body = await readJson(
      c,
      z.object({
        message: z.string().trim().min(1),
        conversation_id: z.uuid().nullable().optional(),
        /** Vrai depuis l'écran « Parler à Hemy » : la réponse sera lue à voix haute. */
        voice: z.boolean().optional(),
      }),
    );
    if (body instanceof Response) return body;

    const conversationId = await ensureConversation(db, body.conversation_id);
    const history = await historyForModel(db, conversationId);
    const turn: TurnState = { conversationId, drafts: [] };
    const tools = buildHemyTools({ db, extract: deps.extract, today }, turn);

    const reply = await deps.hemy({
      messages: [...history, { role: "user", content: body.message }],
      tools,
      todayIso: today(),
      todayLong: longFrenchDate(new Date(), deps.timezone),
      vocabulary: await listVocabulary(db),
      voice: body.voice ?? false,
    });
    await appendExchange(db, conversationId, body.message, reply);
    return c.json({ conversation_id: conversationId, reply, drafts: turn.drafts });
  });

  api.get("/conversations", async (c) => c.json(await listConversations(db)));

  api.get("/conversations/:id/messages", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    return c.json(await listMessages(db, id));
  });

  // ── Revue du matin ───────────────────────────────────────────────────────
  api.get("/review", async (c) => c.json({ review: await getReview(db, today()) }));

  api.post("/review", async (c) => {
    const body = await readJson(c, z.object({ refresh: z.boolean().default(false) }).default({ refresh: false }));
    if (body instanceof Response) return body;
    return c.json({ review: await prepareReview(body.refresh) });
  });

  /** Le texte des notifications des prochains jours, que le téléphone programme à l'avance. */
  api.get("/review/upcoming", async (c) => {
    const days = Number(c.req.query("days") ?? 14);
    return c.json(await reviewTeasers(db, today(), Number.isFinite(days) ? Math.min(Math.max(Math.round(days), 1), 31) : 14));
  });

  // ── Brouillons ───────────────────────────────────────────────────────────
  // Ceux de la discussion seulement : les brouillons de la revue sont dans l'écran Aujourd'hui.
  api.get("/drafts", async (c) => c.json(await listDrafts(db, { fromChat: true })));

  api.post("/drafts/:id/sent", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    const body = await readJson(c, z.object({ content: z.string().trim().min(1).optional() }).default({}));
    if (body instanceof Response) return body;
    const draft = await db.transaction((tx) => markDraftSent(tx, id, body.content));
    return draft ? c.json(draft) : c.json({ error: "Brouillon introuvable ou déjà traité" }, 404);
  });

  api.post("/drafts/:id/discard", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    return (await discardDraft(db, id)) ? c.body(null, 204) : c.json({ error: "Brouillon introuvable" }, 404);
  });

  // ── Messageries ──────────────────────────────────────────────────────────
  api.get("/messaging", async (c) => {
    const status = await messagingStatus(db, messaging);
    return c.json({ ...status, channels: status.enabled ? await listChannels(db) : [] });
  });

  /** Lire les nouveaux messages maintenant. `digest` : en tirer aussi la mémoire (plus long). */
  api.post("/messaging/sync", async (c) => {
    const body = await readJson(c, z.object({ digest: z.boolean().default(false) }).default({ digest: false }));
    if (body instanceof Response) return body;
    if (!messaging.client) throw new MessagingError("Les messageries ne sont pas branchées.", 503);
    const run = await runMessaging(db, messaging, { digest: body.digest, deadline: Date.now() + DIGEST_BUDGET_MS });
    return c.json({ ...run, channels: await listChannels(db) });
  });

  api.patch("/messaging/channels/:roomId", async (c) => {
    const body = await readJson(c, z.object({ follow: z.boolean().optional(), person_id: z.uuid().nullable().optional() }));
    if (body instanceof Response) return body;
    return c.json(await updateChannel(db, messaging, c.req.param("roomId"), body));
  });

  /** Envoie un brouillon par la passerelle. Uniquement sur ton appui dans l'appli. */
  api.post("/drafts/:id/send", async (c) => {
    const id = c.req.param("id");
    if (!UUID.safeParse(id).success) return c.json({ error: "Id invalide" }, 400);
    const body = await readJson(c, z.object({ content: z.string().trim().min(1).optional() }).default({}));
    if (body instanceof Response) return body;
    return c.json(await sendDraft(db, messaging, id, body.content));
  });

  app.route("/api", api);
  return app;
}
