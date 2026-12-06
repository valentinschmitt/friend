import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/http.js";
import type { Db } from "../src/db/client.js";
import { testDb } from "./helpers.js";
import type { HemyChat } from "../src/llm/hemy.js";
import { emptyExtraction } from "../src/memory/extraction.js";
import type { Extractor } from "../src/memory/notes.js";
import type { Reviewer } from "../src/memory/reviews.js";

const TOKEN = "jeton-de-test-assez-long";
let db: Db;
let app: ReturnType<typeof createApp>;
let lastHemyInput: Parameters<HemyChat>[0] | undefined;

const extract: Extractor = async ({ content }) => ({
  ...emptyExtraction(),
  people: [{ ref: "p1", existing_id: null, name: content.includes("Marc") ? "Marc" : "Léa", aliases: [], relationship_to_me: "ami", circle: 3, birthday: null }],
  facts: [{ person_ref: "p1", category: "projets", content: content, happened_on: null }],
});

/** Faux Hemy : utilise vraiment ses outils, comme le ferait Claude, puis répond. */
const hemy: HemyChat = async (input) => {
  lastHemyInput = input;
  const run = (name: string) => input.tools.find((t) => t.name === name)!.run as (args: unknown) => Promise<unknown>;
  const userMessage = input.messages.at(-1)!.content as string;
  if (!userMessage.includes("écrire")) return "Avec plaisir !";
  const found = JSON.parse((await run("search_people")({ query: "Léa" })) as string);
  if (found.length === 0) return "Je ne connais pas de Léa.";
  await run("create_draft")({
    person_id: found[0].id,
    channel: "whatsapp",
    content: "Coucou Léa ! Alors, ce nouveau projet ?",
    rationale: "Prendre des nouvelles",
  });
  return "Je t'ai préparé un message pour Léa.";
};

/** Fausse revue : un geste avec brouillon pour la première personne du cercle. */
const review: Reviewer = async ({ context }) => ({
  intro: "Belle journée pour prendre des nouvelles.",
  gestures: context.people.slice(0, 1).map((p) => ({
    person_id: p.id,
    action: `Écris à ${p.name}`,
    why: "Son projet avance.",
    message: { channel: "whatsapp" as const, content: `Salut ${p.name} !` },
  })),
});

const call = (path: string, init: RequestInit = {}, token: string | null = TOKEN) =>
  app.request(`/api${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

beforeEach(async () => {
  db = await testDb();
  app = createApp({ db, extract, hemy, review, apiToken: TOKEN, cronSecret: "secret-de-la-tache", timezone: "Europe/Paris" });
});
afterEach(async () => {
  await db.close();
});

describe("API", () => {
  it("refuse les requêtes sans le bon jeton", async () => {
    expect((await call("/people", {}, null)).status).toBe(401);
    expect((await call("/people", {}, "mauvais-jeton")).status).toBe(401);
    expect((await app.request("/health")).status).toBe(200);
  });

  it("enregistre une note et la montre dans les fiches", async () => {
    const res = await call("/notes", { method: "POST", body: JSON.stringify({ content: "Léa lance un podcast", source: "voice" }) });
    expect(res.status).toBe(201);
    const people = (await (await call("/people")).json()) as { id: string; name: string }[];
    expect(people.map((p) => p.name)).toEqual(["Léa"]);
    const lea = (await (await call(`/people/${people[0]!.id}`)).json()) as { facts: { content: string }[] };
    expect(lea.facts[0]!.content).toBe("Léa lance un podcast");
    expect((await call("/notes", { method: "POST", body: JSON.stringify({ content: "  " }) })).status).toBe(400);
  });

  it("met à jour les identifiants de messagerie d'une personne", async () => {
    await call("/notes", { method: "POST", body: JSON.stringify({ content: "Marc déménage" }) });
    const [marc] = (await (await call("/people")).json()) as { id: string }[];
    const res = await call(`/people/${marc!.id}`, {
      method: "PATCH",
      body: JSON.stringify({ circle: 2, handles: { phone: "+33612345678", instagram: "" } }),
    });
    expect(await res.json()).toMatchObject({ circle: 2, handles: { phone: "+33612345678" } });
  });

  it("discute avec Hemy, garde l'historique et renvoie les brouillons", async () => {
    await call("/notes", { method: "POST", body: JSON.stringify({ content: "Léa lance un podcast" }) });

    const first = (await (await call("/chat", { method: "POST", body: JSON.stringify({ message: "Je devrais écrire à qui ?" }) })).json()) as {
      conversation_id: string;
      reply: string;
      drafts: { id: string; person_name: string; channel: string }[];
    };
    expect(first.reply).toBe("Je t'ai préparé un message pour Léa.");
    expect(first.drafts).toEqual([expect.objectContaining({ person_name: "Léa", channel: "whatsapp" })]);

    expect(lastHemyInput!.voice).toBe(false);
    await call("/chat", { method: "POST", body: JSON.stringify({ message: "Merci !", conversation_id: first.conversation_id, voice: true }) });
    expect(lastHemyInput!.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(lastHemyInput!.voice).toBe(true);
    expect(lastHemyInput!.tools.map((t) => t.name)).toContain("tour_next");
    const history = (await (await call(`/conversations/${first.conversation_id}/messages`)).json()) as unknown[];
    expect(history).toHaveLength(4);
    const conversations = (await (await call("/conversations")).json()) as { id: string; message_count: number; preview: string }[];
    expect(conversations).toEqual([
      expect.objectContaining({ id: first.conversation_id, message_count: 4, preview: "Je devrais écrire à qui ?" }),
    ]);

    // Envoyer : le brouillon passe en "envoyé" et compte comme un contact
    const sent = await call(`/drafts/${first.drafts[0]!.id}/sent`, { method: "POST", body: JSON.stringify({ content: "Coucou Léa !!" }) });
    expect(await sent.json()).toMatchObject({ status: "sent", content: "Coucou Léa !!" });
    const [lea] = (await (await call("/people")).json()) as { days_since_contact: number | null }[];
    expect(lea!.days_since_contact).toBe(0);
    expect(await (await call("/drafts")).json()).toEqual([]);
  });

  it("prépare la revue du matin la nuit, et la garde à part des brouillons de la discussion", async () => {
    await call("/notes", { method: "POST", body: JSON.stringify({ content: "Léa lance un podcast" }) });
    expect(await (await call("/review")).json()).toEqual({ review: null });

    const cron = (auth?: string) => app.request("/cron/morning-review", { headers: auth ? { authorization: auth } : {} });
    expect((await cron()).status).toBe(401);
    expect((await cron("Bearer mauvais")).status).toBe(401);
    const night = await cron("Bearer secret-de-la-tache");
    expect(night.status).toBe(200);
    expect(await night.json()).toMatchObject({ gestures: 1 });

    const { review: morning } = (await (await call("/review")).json()) as {
      review: { intro: string; items: { person_name: string; action: string; draft: { content: string } | null }[] };
    };
    expect(morning.intro).toBe("Belle journée pour prendre des nouvelles.");
    expect(morning.items).toEqual([
      expect.objectContaining({ person_name: "Léa", action: "Écris à Léa", draft: expect.objectContaining({ content: "Salut Léa !" }) }),
    ]);
    // Le brouillon de la revue ne s'affiche pas dans la discussion.
    expect(await (await call("/drafts")).json()).toEqual([]);

    const teasers = (await (await call("/review/upcoming?days=3")).json()) as { day: string; body: string | null }[];
    expect(teasers).toHaveLength(3);
  });

  it("renvoie une erreur lisible quand l'analyse échoue, sans perdre la note", async () => {
    const failing = createApp({
      db,
      extract: async () => {
        throw new Error("Claude indisponible");
      },
      hemy,
      review,
      apiToken: TOKEN,
      timezone: "Europe/Paris",
    });
    const res = await failing.request("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ content: "Appel avec Léa" }),
    });
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string; noteId: string };
    expect(body.error).toMatch(/gardée.*Claude indisponible/);
    expect(body.noteId).toBeTruthy();
    const retry = await call(`/notes/${body.noteId}/retry`, { method: "POST" });
    expect(retry.status).toBe(200);
  });

  it("garde le lexique de la dictée et le donne au téléphone, à l'extraction et à Hemy", async () => {
    await call("/notes", { method: "POST", body: JSON.stringify({ content: "Café avec Léa", source: "voice" }) });

    const saved = await call("/vocabulary", {
      method: "PUT",
      body: JSON.stringify({ words: [" Velotte ", "velotte", "", "Chaprais"] }),
    });
    expect(await saved.json()).toEqual({ words: ["Chaprais", "Velotte"] });
    expect(await (await call("/vocabulary")).json()).toEqual({ words: ["Chaprais", "Velotte"], names: ["Léa"] });

    let seen: string[] = [];
    const spying = createApp({
      db,
      extract: async (input) => {
        seen = input.context.vocabulary;
        return extract(input);
      },
      hemy,
      review,
      apiToken: TOKEN,
      timezone: "Europe/Paris",
    });
    await spying.request("/api/notes", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ content: "Je passe à Velotte", source: "voice" }),
    });
    expect(seen).toEqual(["Chaprais", "Velotte"]);

    await call("/chat", { method: "POST", body: JSON.stringify({ message: "Salut" }) });
    expect(lastHemyInput?.vocabulary).toEqual(["Chaprais", "Velotte"]);
  });
});
