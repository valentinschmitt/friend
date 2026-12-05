import type { Db, Queryable } from "../db/client.js";

/**
 * Le lexique de la dictée : les mots que la reconnaissance vocale comprend mal (un quartier,
 * un surnom, un nom de famille rare…). Le téléphone s'en sert pour guider la reconnaissance,
 * et Claude pour corriger ce qui a quand même été mal transcrit.
 */
export async function listVocabulary(db: Queryable): Promise<string[]> {
  const rows = await db.query<{ word: string }>(`SELECT word FROM vocabulary ORDER BY lower(word)`);
  return rows.map((r) => r.word);
}

/** Remplace tout le lexique. Les doublons (à la casse près) et les mots vides sont ignorés. */
export async function setVocabulary(db: Db, words: string[]): Promise<string[]> {
  const unique = new Map<string, string>();
  for (const raw of words) {
    const word = raw.trim().replace(/\s+/g, " ");
    if (word && !unique.has(word.toLowerCase())) unique.set(word.toLowerCase(), word);
  }
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM vocabulary`);
    for (const word of unique.values()) await tx.query(`INSERT INTO vocabulary (word) VALUES ($1)`, [word]);
  });
  return listVocabulary(db);
}

/** Tout ce que la dictée doit savoir reconnaître : le lexique, plus les noms et surnoms du cercle. */
export async function dictationWords(db: Queryable): Promise<{ words: string[]; names: string[] }> {
  const [words, people] = await Promise.all([
    listVocabulary(db),
    db.query<{ name: string; aliases: string[] }>(`SELECT name, aliases FROM persons ORDER BY circle ASC NULLS LAST, name`),
  ]);
  // « Marc (collègue) » : seul « Marc » se prononce.
  const names = new Set(people.flatMap((p) => [p.name, ...p.aliases]).map((n) => n.replace(/\s*\(.*\)\s*$/, "").trim()).filter(Boolean));
  return { words, names: [...names] };
}
