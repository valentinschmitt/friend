import type { Hono } from "hono";
import { config } from "./config.js";
import { openDb, type Db } from "./db/client.js";
import { createApp } from "./http.js";
import { anthropic } from "./llm/client.js";
import { createClaudeExtractor } from "./llm/extract.js";
import { createClaudeHemy } from "./llm/hemy.js";
import { createClaudeReviewer } from "./llm/review.js";
import { createMatrixClient } from "./messaging/matrix.js";

/** Assemble le serveur réel : base de données, Claude, routes. */
export async function createHemyApp(): Promise<{ app: Hono; db: Db }> {
  if (config.apiToken.length < 16) {
    throw new Error("HEMY_API_TOKEN manquant ou trop court (16 caractères minimum).");
  }
  if (process.env.VERCEL && !config.databaseUrl) {
    // Sur Vercel, le disque n'est pas conservé : la base embarquée perdrait tout.
    throw new Error("DATABASE_URL manquant : branche une base Postgres (Neon) au projet Vercel.");
  }

  const db = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });
  const extract = createClaudeExtractor({ client: anthropic, model: config.models.extract, userName: config.userName, timezone: config.timezone });
  const app = createApp({
    db,
    extract,
    hemy: createClaudeHemy({ client: anthropic, model: config.models.chat, userName: config.userName }),
    review: createClaudeReviewer({ client: anthropic, model: config.models.review, userName: config.userName }),
    apiToken: config.apiToken,
    cronSecret: config.cronSecret,
    timezone: config.timezone,
    messaging: {
      client:
        config.matrixUrl && config.matrixToken
          ? createMatrixClient({ homeserverUrl: config.matrixUrl, accessToken: config.matrixToken })
          : undefined,
      extract,
      userName: config.userName,
      timezone: config.timezone,
      retentionDays: config.messagesRetentionDays,
    },
  });
  return { app, db };
}
