import { PGlite } from "@electric-sql/pglite";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { SCHEMA } from "./schema.js";

/** Ce dont le code a besoin pour lire/écrire : une requête SQL paramétrée. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  /** Exécute plusieurs instructions SQL d'un coup (sans paramètres). */
  exec(sql: string): Promise<void>;
  /** Tout ou rien : si `fn` lève une erreur, rien n'est écrit. */
  transaction<R>(fn: (tx: Queryable) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

/** Postgres embarqué (PGlite) : pratique en local, rien à installer. */
export function pgliteDb(pglite: PGlite): Db {
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await pglite.query<T>(sql, params)).rows;
    },
    async exec(sql: string) {
      await pglite.exec(sql);
    },
    async transaction<R>(fn: (tx: Queryable) => Promise<R>) {
      return pglite.transaction(async (tx) =>
        fn({
          async query<T>(sql: string, params: unknown[] = []) {
            return (await tx.query<T>(sql, params)).rows;
          },
        }),
      );
    },
    close: () => pglite.close(),
  };
}

/** Vrai serveur Postgres (production). */
export function postgresDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url });
  // Sur Vercel, libère les connexions inutilisées quand la fonction se met en veille.
  attachDatabasePool(pool);
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await pool.query(sql, params)).rows as T[];
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async transaction<R>(fn: (tx: Queryable) => Promise<R>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          async query<T>(sql: string, params: unknown[] = []) {
            return (await client.query(sql, params)).rows as T[];
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/** Ouvre la base et crée les tables qui manquent. Sans argument : base en mémoire (tests). */
export async function openDb(opts: { databaseUrl?: string; pgliteDir?: string } = {}): Promise<Db> {
  if (opts.databaseUrl) {
    const db = postgresDb(opts.databaseUrl);
    await db.transaction(async (tx) => {
      // Plusieurs instances peuvent démarrer en même temps (Vercel) : ce verrou
      // empêche qu'elles créent les tables en parallèle.
      await tx.query("SELECT pg_advisory_xact_lock(724242)");
      await tx.query(SCHEMA);
    });
    return db;
  }
  const db = pgliteDb(opts.pgliteDir ? new PGlite(opts.pgliteDir) : new PGlite());
  await db.exec(SCHEMA);
  return db;
}
