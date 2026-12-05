import { Hono } from "hono";
import { createHemyApp } from "./bootstrap.js";

/**
 * Point d'entrée sur Vercel : Vercel détecte une appli Hono exportée par défaut.
 * Le serveur est assemblé une fois par instance, et chaque requête attend qu'il soit prêt.
 * En local, c'est `src/dev.ts` qui sert (npm run dev).
 */
const ready = createHemyApp();
ready.catch((err) => console.error("Démarrage impossible :", err));

const app = new Hono();
app.all("*", async (c) => {
  try {
    const { app: hemy } = await ready;
    return hemy.fetch(c.req.raw);
  } catch (err) {
    return c.json({ error: `Serveur mal configuré : ${err instanceof Error ? err.message : String(err)}` }, 500);
  }
});

export default app;
