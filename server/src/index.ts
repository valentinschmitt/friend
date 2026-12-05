import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { openDb } from "./db/client.js";
import { anthropic } from "./llm/client.js";
import { createClaudeExtractor } from "./llm/extract.js";
import { createClaudeHemy } from "./llm/hemy.js";

if (config.apiToken.length < 16) {
  console.error("HEMY_API_TOKEN manquant ou trop court (16 caractères minimum). Voir server/.env.example.");
  process.exit(1);
}

const db = await openDb({ databaseUrl: config.databaseUrl, pgliteDir: config.pgliteDir });

const app = createApp({
  db,
  extract: createClaudeExtractor({ client: anthropic, model: config.model, userName: config.userName, timezone: config.timezone }),
  hemy: createClaudeHemy({ client: anthropic, model: config.model, userName: config.userName }),
  apiToken: config.apiToken,
  timezone: config.timezone,
});

// 0.0.0.0 : accessible depuis ton téléphone sur le même Wi-Fi.
serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
  console.log(`Hemy écoute sur le port ${info.port} (base : ${config.databaseUrl ? "Postgres" : config.pgliteDir})`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await db.close();
    process.exit(0);
  });
}
