import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.js";
import { tourNext } from "../src/memory/tour.js";
import { testDb } from "./helpers.js";

let db: Db;

async function person(name: string, circle: number | null, reviewedDaysAgo: number | null = null) {
  const [row] = await db.query<{ id: string }>(
    `INSERT INTO persons (name, circle, reviewed_at)
     VALUES ($1, $2, CASE WHEN $3::int IS NULL THEN NULL ELSE now() - make_interval(days => $3::int) END)
     RETURNING id`,
    [name, circle, reviewedDaysAgo],
  );
  return row!.id;
}

beforeEach(async () => {
  db = await testDb();
});
afterEach(async () => {
  await db.close();
});

describe("le tour du cercle", () => {
  it("commence par les plus proches, avance et reprend là où il s'était arrêté", async () => {
    await person("Zoé", 3);
    const lea = await person("Léa", 1);
    await person("Marc", null);
    await person("Paul", 2, 3); // vu il y a 3 jours : déjà fait

    let step = await tourNext(db);
    expect(step.next?.name).toBe("Léa");
    expect(step).toMatchObject({ done: 1, total: 4 });

    step = await tourNext(db, { doneId: lea });
    expect(step.next?.name).toBe("Zoé");
    expect(step.done).toBe(2);

    // Une nouvelle conversation reprend au même endroit.
    expect((await tourNext(db)).next?.name).toBe("Zoé");

    step = await tourNext(db, { doneId: step.next!.id });
    expect(step.next?.name).toBe("Marc");
    step = await tourNext(db, { doneId: step.next!.id });
    expect(step).toMatchObject({ next: null, done: 4, total: 4 });
  });

  it("peut se limiter aux plus proches et repasse ceux vus il y a longtemps", async () => {
    await person("Léa", 1, 3);
    await person("Zoé", 3);
    await person("Anne", 2, 60); // vue il y a deux mois : à refaire

    const step = await tourNext(db, { maxCircle: 2 });
    expect(step.next?.name).toBe("Anne");
    expect(step).toMatchObject({ done: 1, total: 2 });
    // La fiche complète vient avec, pour que Hemy sache de quoi parler.
    expect(step.next).toHaveProperty("facts");
  });
});
