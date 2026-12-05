import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.js";
import { testDb } from "./helpers.js";
import { emptyExtraction, type Extraction } from "../src/memory/extraction.js";
import { describeSummary } from "../src/memory/ingest.js";
import { ingestNote, NoteProcessingError, processNote, type Extractor } from "../src/memory/notes.js";
import { extractionContext, getPerson, getUpcoming, listPeople, searchMemory, searchPeople } from "../src/memory/queries.js";

let db: Db;
beforeEach(async () => {
  db = await testDb();
});
afterEach(async () => {
  await db.close();
});

/** Un faux extracteur : renvoie une extraction écrite à la main, comme le ferait Claude. */
const fixed =
  (extraction: Extraction): Extractor =>
  async () =>
    extraction;

const firstNote: Extraction = {
  ...emptyExtraction(),
  people: [
    { ref: "p1", existing_id: null, name: "Léa", aliases: ["Lélé"], relationship_to_me: "amie de fac", circle: 2, birthday: "03-14" },
    { ref: "p2", existing_id: null, name: "Tom", aliases: [], relationship_to_me: null, circle: null, birthday: null },
  ],
  facts: [
    { person_ref: "p1", category: "travail", content: "Change de travail en janvier, rejoint une startup de la santé", happened_on: null },
    { person_ref: "p2", category: "couple", content: "Se marie en juin", happened_on: "2027-06-12" },
    { person_ref: "p9", category: "autre", content: "Réf inconnue : doit être ignoré", happened_on: null },
  ],
  relations: [{ person_a_ref: "p1", person_b_ref: "p2", kind: "frère/sœur", description: "Tom est le frère de Léa" }],
  interactions: [
    { person_refs: ["p1"], occurred_on: "2026-12-04", channel: "en_personne", summary: "Café ensemble", tone: "positif", initiated_by: "eux" },
  ],
  commitments: [
    { person_ref: "p1", kind: "a_suivre", owner: "moi", description: "Demander comment s'est passé son entretien", due_date: "2026-12-10" },
    { person_ref: "p1", kind: "promesse", owner: "moi", description: "Lui prêter Sapiens", due_date: "pas une date" },
  ],
};

describe("ingestion d'une note", () => {
  it("dit ce qui a été rangé sur la fiche, même sans « fait » (bug : un anniversaire semblait perdu)", async () => {
    const birthdayOnly = (existingId: string | null): Extraction => ({
      ...emptyExtraction(),
      people: [
        { ref: "p1", existing_id: existingId, name: "Laure Sanglard", aliases: [], relationship_to_me: null, circle: null, birthday: "11-29" },
      ],
    });

    const first = await ingestNote(db, fixed(birthdayOnly(null)), { content: "L'anniversaire de Laure est le 29 novembre", source: "chat" });
    expect(first.summary.people).toEqual([
      expect.objectContaining({ name: "Laure Sanglard", isNew: true, details: ["anniversaire le 29 novembre"] }),
    ]);
    expect(describeSummary(first.summary)).toBe("Enregistré dans la mémoire.\n- Laure Sanglard (nouvelle fiche) : anniversaire le 29 novembre");

    // Redire la même chose ne change rien, et le dit ; une info nouvelle sur la fiche est signalée.
    const laureId = first.summary.people[0]!.id;
    const again = await ingestNote(db, fixed(birthdayOnly(laureId)), { content: "Laure : anniversaire le 29 novembre", source: "chat" });
    expect(again.summary.people[0]!.details).toEqual([]);
    const update: Extraction = {
      ...emptyExtraction(),
      people: [{ ref: "p1", existing_id: laureId, name: "Laure", aliases: ["Lolo"], relationship_to_me: "cousine", circle: 2, birthday: null }],
      facts: [{ person_ref: "p1", category: "travail", content: "Infirmière à Lyon", happened_on: null }],
    };
    const third = await ingestNote(db, fixed(update), { content: "Ma cousine Laure (Lolo), infirmière à Lyon", source: "chat" });
    expect(describeSummary(third.summary)).toBe(
      "Enregistré dans la mémoire.\n- Laure Sanglard : lien : cousine, cercle 2 (proche), surnom : Lolo\nEt : 1 fait.",
    );
    expect(await getPerson(db, laureId)).toMatchObject({ birthday: "11-29", relationship: "cousine", circle: 2 });
  });

  it("le dit clairement quand rien n'a pu être retenu", () => {
    expect(describeSummary({ people: [], facts: 0, relations: 0, interactions: 0, commitments: 0, completedCommitments: 0 })).toMatch(
      /^Rien n'a été enregistré/,
    );
  });

  it("crée les personnes, faits, relations, échanges et engagements", async () => {
    const { summary } = await ingestNote(db, fixed(firstNote), {
      content: "Café avec Léa hier…",
      source: "voice",
      occurredAt: new Date("2026-12-05T09:00:00Z"),
    });

    expect(summary.people.map((p) => [p.name, p.isNew])).toEqual([
      ["Léa", true],
      ["Tom", true],
    ]);
    expect(summary).toMatchObject({ facts: 2, relations: 1, interactions: 1, commitments: 2 });

    const lea = await getPerson(db, summary.people[0]!.id);
    expect(lea).toMatchObject({ name: "Léa", circle: 2, birthday: "03-14", relationship: "amie de fac", aliases: ["Lélé"] });
    expect(lea!.relations).toEqual([expect.objectContaining({ other_name: "Tom", kind: "frère/sœur", direction: "out" })]);
    expect(lea!.interactions[0]).toMatchObject({ channel: "en_personne", tone: 1, initiated_by: "eux" });
    // une date invalide devient null au lieu de faire échouer la note
    expect(lea!.commitments.find((c) => c.kind === "promesse")?.due_date).toBeNull();

    const [note] = await db.query<{ status: string }>("SELECT status FROM notes");
    expect(note!.status).toBe("processed");
  });

  it("met à jour une personne connue sans effacer ce qu'on savait", async () => {
    const { summary } = await ingestNote(db, fixed(firstNote), { content: "n1", source: "text" });
    const leaId = summary.people[0]!.id;

    const second: Extraction = {
      ...emptyExtraction(),
      people: [{ ref: "p1", existing_id: leaId, name: "Léa", aliases: ["Lili"], relationship_to_me: null, circle: null, birthday: null }],
      facts: [{ person_ref: "p1", category: "humeur", content: "Stressée par son préavis", happened_on: null }],
    };
    const res = await ingestNote(db, fixed(second), { content: "n2", source: "text" });
    expect(res.summary.people).toEqual([{ id: leaId, name: "Léa", isNew: false, details: ["surnom : Lili"] }]);

    const lea = await getPerson(db, leaId);
    expect(lea!.relationship).toBe("amie de fac");
    expect(lea!.circle).toBe(2);
    expect([...lea!.aliases].sort()).toEqual(["Lili", "Lélé"]);
    expect(lea!.facts).toHaveLength(2);
    expect(await db.query("SELECT id FROM persons")).toHaveLength(2);
  });

  it("clôt les engagements que la note montre comme accomplis", async () => {
    await ingestNote(db, fixed(firstNote), { content: "n1", source: "text" });
    const { openCommitments } = await extractionContext(db);
    const promise = openCommitments.find((c) => c.kind === "promesse")!;

    const res = await ingestNote(db, fixed({ ...emptyExtraction(), completed_commitment_ids: [promise.id, "pas-un-uuid"] }), {
      content: "J'ai prêté Sapiens à Léa",
      source: "text",
    });
    expect(res.summary.completedCommitments).toBe(1);
    expect((await extractionContext(db)).openCommitments).toHaveLength(1);
  });

  it("garde la note et la marque en échec si l'analyse plante, puis permet de réessayer", async () => {
    const failing: Extractor = async () => {
      throw new Error("API indisponible");
    };
    const err = await ingestNote(db, failing, { content: "Dîner chez Léa", source: "text" }).catch((e) => e);
    expect(err).toBeInstanceOf(NoteProcessingError);
    const [note] = await db.query<{ id: string; status: string; error: string }>("SELECT id, status, error FROM notes");
    expect(note).toMatchObject({ status: "failed", error: "API indisponible" });
    expect(await db.query("SELECT id FROM persons")).toHaveLength(0);

    const retried = await processNote(db, fixed(firstNote), note!.id);
    expect(retried.summary.people).toHaveLength(2);
    await expect(processNote(db, fixed(firstNote), note!.id)).rejects.toThrow(/déjà été analysée/);
  });
});

describe("lectures du graphe", () => {
  beforeEach(async () => {
    await ingestNote(db, fixed(firstNote), { content: "Café avec Léa, elle change de boulot", source: "voice", occurredAt: new Date("2026-12-04T10:00:00Z") });
  });

  it("liste les personnes avec le dernier contact", async () => {
    const people = await listPeople(db, { sort: "last_contact" });
    expect(people.map((p) => p.name)).toEqual(["Tom", "Léa"]); // jamais vu d'abord
    const lea = people.find((p) => p.name === "Léa")!;
    expect(lea.days_since_contact).toBeGreaterThanOrEqual(0);
    expect(lea.open_commitments).toBe(2);
    expect(await listPeople(db, { maxCircle: 2 })).toHaveLength(1);
  });

  it("cherche par nom, surnom et faits", async () => {
    expect((await searchPeople(db, "lélé")).map((p) => p.name)).toEqual(["Léa"]);
    expect((await searchPeople(db, "startup")).map((p) => p.name)).toEqual(["Léa"]);
    const hits = await searchMemory(db, "boulot santé");
    expect(hits.map((h) => h.type).sort()).toEqual(["fact", "note"]);
  });

  it("annonce les échéances et anniversaires à venir", async () => {
    const soon = await getUpcoming(db, "2026-12-05", 14);
    expect(soon).toEqual([expect.objectContaining({ type: "commitment", date: "2026-12-10", person_name: "Léa", overdue: false })]);
    const march = await getUpcoming(db, "2027-03-10", 7);
    expect(march.map((u) => [u.type, u.date])).toEqual([
      ["commitment", "2026-12-10"], // en retard
      ["birthday", "2027-03-14"],
    ]);
    expect(march[0]!.overdue).toBe(true);
  });
});
