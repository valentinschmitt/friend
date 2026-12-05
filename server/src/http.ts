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

export interface AppDeps {
  db: Db;
  extract: Extractor;
  hemy: HemyChat;
  apiToken: string;
  timezone: string;
}

const UUID = z.uuid();

/** Message d'erreur lisible pour l'appli, sans fuite de détails techniques inutiles. */
function errorMessage(err: unknown): string {
  if (err instanceof RefusalError) return err.message;
  if (err instanceof Anthropic.AuthenticationError) return "Clé API Anthropic invalide ou absente (voir server/.env).";
  if (err instanceof Anthropic.RateLimitError) return "Trop de requêtes vers Claude, réessaie dans un instant.";
  if (err instanceof Anthropic.APIError) return `Erreur de l'API Claude (${err.status ?? "réseau"}).`;
  if (err instanceof NoteProcessingError) return `La note est gardée mais n'a pas pu être analysée : ${err.message}`;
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
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true }));

  const api = new Hono();
  api.use("*", bearerAuth({ token: deps.apiToken }));
  api.use("*", async (c, next) => {
    const started = Date.now();
    await next();
    if (c.req.method !== "GET") console.log(`${c.req.method} ${c.req.path} → ${c.res.status} en ${Date.now() - started} ms`);
  });

  api.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse(); // ex. 401 du contrôle de jeton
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

  // ── Discussion avec Hemy ─────────────────────────────────────────────────
  api.post("/chat", async (c) => {
    const body = await readJson(
      c,
      z.object({ message: z.string().trim().min(1), conversation_id: z.uuid().nullable().optional() }),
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

  // ── Brouillons ───────────────────────────────────────────────────────────
  api.get("/drafts", async (c) => c.json(await listDrafts(db)));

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

  app.route("/api", api);
  return app;
}
