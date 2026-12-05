import { randomUUID } from "node:crypto";
import pg from "pg";
import { openDb, type Db } from "../src/db/client.js";

/**
 * Base neuve pour un test : PGlite en mémoire par défaut, ou un vrai Postgres si
 * TEST_DATABASE_URL est défini (chaque test a alors son propre schéma).
 */
export async function testDb(): Promise<Db> {
  const base = process.env.TEST_DATABASE_URL;
  if (!base) return openDb();
  const schema = `t_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const url = new URL(base);
  url.searchParams.set("options", `-c search_path=${schema}`);
  return openDb({ databaseUrl: url.toString() });
}
