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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Ouvre une connexion en réessayant : Neon met la base en veille après quelques minutes
 * sans activité, et la première connexion au réveil échoue parfois (« socket disconnected
 * before secure TLS connection »). Rien n'a encore été envoyé à ce stade : réessayer est sûr.
 */
export async function connectWithRetry<C>(
  pool: { connect(): Promise<C> },
  opts: { attempts?: number; delayMs?: number } = {},
): Promise<C> {
  const attempts = opts.attempts ?? 4;
  const delayMs = opts.delayMs ?? 250;
  for (let attempt = 1; ; attempt++) {
    try {
      return await pool.connect();
    } catch (err) {
      if (attempt >= attempts) throw err;
      console.warn(`Connexion à la base impossible (essai ${attempt}/${attempts}), nouvel essai…`, err instanceof Error ? err.message : err);
      await sleep(delayMs * 2 ** (attempt - 1));
    }
  }
}

/** Vrai serveur Postgres (production). */
export function postgresDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 15_000 });
  // Sur Vercel, libère les connexions inutilisées quand la fonction se met en veille.
  attachDatabasePool(pool);
  // Une connexion inactive coupée par la base ne doit pas faire planter le serveur.
  pool.on("error", (err) => console.warn("Connexion inactive perdue :", err.message));

  /** Prête une connexion à `fn`, et jette celle-ci si elle a lâché en route. */
  async function withClient<R>(fn: (client: pg.PoolClient) => Promise<R>): Promise<R> {
    const client = await connectWithRetry<pg.PoolClient>(pool);
    try {
      const result = await fn(client);
      client.release();
      return result;
    } catch (err) {
      // Une erreur SQL laisse la connexion utilisable ; une coupure réseau, non.
      client.release(err instanceof pg.DatabaseError ? undefined : (err as Error));
      throw err;
    }
  }

  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return withClient(async (client) => (await client.query(sql, params)).rows as T[]);
    },
    async exec(sql: string) {
      await withClient((client) => client.query(sql));
    },
    async transaction<R>(fn: (tx: Queryable) => Promise<R>) {
      return withClient(async (client) => {
        await client.query("BEGIN");
        try {
          const result = await fn({
            async query<T>(sql: string, params: unknown[] = []) {
              return (await client.query(sql, params)).rows as T[];
            },
          });
          await client.query("COMMIT");
          return result;
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        }
      });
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
