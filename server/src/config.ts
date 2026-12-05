import "dotenv/config";

/** Réglages du serveur, lus depuis les variables d'environnement (voir .env.example). */
export const config = {
  port: Number(process.env.PORT || 8787),
  /** Jeton partagé avec l'appli : Hemy est un outil perso, un seul utilisateur. */
  apiToken: process.env.HEMY_API_TOKEN ?? "",
  /** Envoyé par Vercel à la tâche planifiée de la revue du matin. */
  cronSecret: process.env.CRON_SECRET || undefined,
  /** Vide → Postgres embarqué (PGlite) dans `pgliteDir`. */
  databaseUrl: process.env.DATABASE_URL || undefined,
  pgliteDir: process.env.PGLITE_DIR || "./data/pglite",
  model: process.env.HEMY_MODEL || "claude-opus-5-5",
  timezone: process.env.HEMY_TIMEZONE || "Europe/Paris",
  userName: process.env.HEMY_USER_NAME || "moi",
};
