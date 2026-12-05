import { Hono } from "hono";
import { createHemyApp } from "./bootstrap.js";

/**
 * Point d'entrée sur Vercel : Vercel détecte une appli Hono exportée par défaut.
 * Le serveur est assemblé une fois par instance, à la première requête. Si l'assemblage
 * échoue (base injoignable un instant, variable manquante), la requête suivante réessaie :
 * une erreur passagère ne doit pas bloquer l'instance jusqu'à son arrêt.
 * En local, c'est `src/dev.ts` qui sert (npm run dev).
 */
let ready: ReturnType<typeof createHemyApp> | null = null;

function hemyApp() {
  ready ??= createHemyApp().catch((err: unknown) => {
    console.error("Démarrage impossible :", err);
    ready = null;
    throw err;
  });
  return ready;
}

const app = new Hono();
app.all("*", async (c) => {
  try {
    const { app: hemy } = await hemyApp();
    return hemy.fetch(c.req.raw);
  } catch (err) {
    return c.json({ error: `Serveur indisponible : ${err instanceof Error ? err.message : String(err)}` }, 503);
  }
});

export default app;
