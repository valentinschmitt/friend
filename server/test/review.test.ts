import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../src/db/client.js";
import { reviewUserMessage } from "../src/llm/prompts.js";
import { isoDate } from "../src/memory/dates.js";
import { addDays, ensureReview, getReview, reviewTeasers, type Reviewer, type ReviewContext } from "../src/memory/reviews.js";
import { testDb } from "./helpers.js";

const TODAY = isoDate(new Date(), "Europe/Paris");
let db: Db;

async function person(name: string, fields: { circle?: number; birthday?: string; handles?: Record<string, string> } = {}) {
  const [row] = await db.query<{ id: string }>(
    `INSERT INTO persons (name, circle, birthday, handles) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
    [name, fields.circle ?? null, fields.birthday ?? null, JSON.stringify(fields.handles ?? {})],
  );
  return row!.id;
}

async function contact(personId: string, daysAgo: number, summary: string) {
  const [i] = await db.query<{ id: string }>(
    `INSERT INTO interactions (occurred_at, channel, summary) VALUES (now() - $1::int * interval '1 day', 'en_personne', $2) RETURNING id`,
    [daysAgo, summary],
  );
  await db.query(`INSERT INTO interaction_participants (interaction_id, person_id) VALUES ($1, $2)`, [i!.id, personId]);
}

async function commitment(personId: string, kind: string, owner: string, description: string, dueDate: string) {
  await db.query(`INSERT INTO commitments (person_id, kind, owner, description, due_date) VALUES ($1, $2, $3, $4, $5)`, [
    personId,
    kind,
    owner,
    description,
    dueDate,
  ]);
}

beforeEach(async () => {
  db = await testDb();
});
afterEach(async () => {
  await db.close();
});

describe("revue du matin", () => {
  it("ne dérange pas Claude quand la mémoire est vide", async () => {
    const reviewer = vi.fn<Reviewer>();
    const review = await ensureReview(db, reviewer, { day: TODAY, dayLong: "aujourd'hui" });
    expect(reviewer).not.toHaveBeenCalled();
    expect(review.items).toEqual([]);
    expect(review.intro).toMatch(/mémoire est encore vide/);
  });

  it("donne à Hemy le cercle, ce qui est daté, et garde la revue pour la journée", async () => {
    const laure = await person("Laure", { circle: 2, birthday: TODAY.slice(5), handles: { whatsapp: "+33600000000", instagram: "" } });
    const marc = await person("Marc", { circle: 2 });
    await contact(marc, 40, "Dîner chez Marc");
    await commitment(marc, "a_suivre", "eux", "Entretien chez Doctolib", TODAY);

    let seen: ReviewContext | undefined;
    const reviewer = vi.fn<Reviewer>(async ({ context }) => {
      seen = context;
      return {
        intro: "Grosse journée : c'est l'anniversaire de Laure.",
        gestures: [
          { person_id: laure, action: "Souhaite-lui son anniversaire", why: "C'est aujourd'hui.", message: { channel: "whatsapp", content: "Joyeux anniversaire Laure !" } },
          { person_id: "id-inventé", action: "Écris à Paul", why: "…", message: null },
          { person_id: marc, action: "Demande à Marc comment s'est passé son entretien", why: "C'était aujourd'hui.", message: null },
        ],
      };
    });

    const review = await ensureReview(db, reviewer, { day: TODAY, dayLong: "aujourd'hui" });
    expect(seen!.people.find((p) => p.id === laure)).toMatchObject({ channels: ["whatsapp"], days_since_contact: null });
    expect(seen!.people.find((p) => p.id === marc)).toMatchObject({ days_since_contact: 40, last_contact_summary: "Dîner chez Marc" });
    expect(seen!.upcoming.map((u) => u.description)).toEqual(expect.arrayContaining(["Anniversaire de Laure", "Entretien chez Doctolib"]));

    // La personne inventée est écartée ; seul le geste écrit a un brouillon.
    expect(review.items.map((i) => [i.person_name, i.draft?.content ?? null])).toEqual([
      ["Laure", "Joyeux anniversaire Laure !"],
      ["Marc", null],
    ]);
    expect(review.items[0]!.draft).toMatchObject({ channel: "whatsapp", rationale: "C'est aujourd'hui.", status: "pending" });

    // Une seule revue par jour : on ne rappelle pas Claude.
    await ensureReview(db, reviewer, { day: TODAY, dayLong: "aujourd'hui" });
    expect(reviewer).toHaveBeenCalledTimes(1);
  });

  it("refaire la revue remplace ses brouillons ; une nouvelle journée écarte ceux de la veille", async () => {
    const lea = await person("Léa", { circle: 3 });
    let n = 0;
    const reviewer: Reviewer = async () => ({
      intro: `Revue ${++n}`,
      gestures: [{ person_id: lea, action: "Écris à Léa", why: "Ça fait longtemps.", message: { channel: "sms", content: `Message ${n}` } }],
    });

    const first = await ensureReview(db, reviewer, { day: TODAY, dayLong: "" });
    const again = await ensureReview(db, reviewer, { day: TODAY, dayLong: "", refresh: true });
    expect(again.intro).toBe("Revue 2");
    const status = async (id: string) => (await db.query<{ status: string }>(`SELECT status FROM drafts WHERE id = $1`, [id]))[0]!.status;
    expect(await status(first.items[0]!.draft!.id)).toBe("discarded");
    expect(await status(again.items[0]!.draft!.id)).toBe("pending");

    const tomorrow = await ensureReview(db, reviewer, { day: addDays(TODAY, 1), dayLong: "" });
    expect(await status(again.items[0]!.draft!.id)).toBe("discarded");
    expect(tomorrow.items[0]!.draft!.status).toBe("pending");
    // La revue d'hier reste lisible, son brouillon apparaît comme écarté.
    expect((await getReview(db, TODAY))!.items[0]!.draft!.status).toBe("discarded");
  });

  it("annonce ce qui est daté dans le texte des notifications à venir", async () => {
    const laure = await person("Laure", { birthday: `1990-${addDays(TODAY, 2).slice(5)}` });
    const marc = await person("Marc");
    await commitment(marc, "promesse", "moi", "Lui prêter le livre de Rovelli", addDays(TODAY, 2));
    await commitment(marc, "a_suivre", "eux", "Résultats d'examen", addDays(TODAY, 1));
    await commitment(laure, "a_suivre", "eux", "Déménagement", addDays(TODAY, -3)); // en retard : pas dans les notifications

    const teasers = await reviewTeasers(db, TODAY, 4);
    expect(teasers).toEqual([
      { day: TODAY, body: null },
      { day: addDays(TODAY, 1), body: "Marc : Résultats d'examen" },
      { day: addDays(TODAY, 2), body: "Ta promesse à Marc : Lui prêter le livre de Rovelli · C'est l'anniversaire de Laure" },
      { day: addDays(TODAY, 3), body: null },
    ]);
  });

  it("présente le cercle à Claude de façon lisible", () => {
    const text = reviewUserMessage({
      todayIso: "2026-12-05",
      todayLong: "samedi 5 décembre 2026",
      context: {
        people: [
          {
            id: "p-1",
            name: "Laure",
            relationship: "cousine",
            circle: 2,
            birthday: "12-05",
            days_since_contact: 1,
            last_contact_summary: "Appel",
            recent_facts: ["Commence un nouveau travail"],
            open_commitments: [],
            channels: ["whatsapp"],
          },
        ],
        upcoming: [
          { type: "birthday", id: "p-1", person_id: "p-1", person_name: "Laure", date: "2026-12-05", kind: "anniversaire", owner: null, description: "Anniversaire de Laure", overdue: false },
        ],
        recentSuggestions: [{ day: "2026-12-04", person_name: "Marc", action: "Appelle Marc", done: true }],
      },
    });
    expect(text).toContain("id: p-1 | nom: Laure | lien: cousine | cercle: 2 (proche) | dernier contact : il y a 1 jour (Appel) | anniversaire : 5 décembre");
    expect(text).toContain("- 2026-12-05 (aujourd'hui) | Laure | anniversaire | Anniversaire de Laure");
    expect(text).toContain("- 2026-12-04 | Marc | Appelle Marc | message envoyé");
  });
});
