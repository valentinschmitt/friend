import { serve } from "@hono/node-server";
import { createHemyApp } from "./bootstrap.js";
import { config } from "./config.js";

/** Serveur local (npm run dev). Sur Vercel, c'est src/index.ts qui sert. */
const { app, db } = await createHemyApp().catch((err: Error) => {
  console.error(err.message, "Voir server/.env.example.");
  process.exit(1);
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
