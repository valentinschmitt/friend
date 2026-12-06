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
  /**
   * Un modèle par tâche, pour ne payer le plus cher que là où il se voit (voir .env.example).
   * HEMY_MODEL, s'il est défini, s'applique à toutes les tâches qui n'ont pas leur propre réglage.
   */
  models: {
    /** La discussion avec Hemy, écrite ou à voix haute : rapide et à moitié prix. */
    chat: process.env.HEMY_CHAT_MODEL || process.env.HEMY_MODEL || "claude-sonnet-5-5",
    /** Notes et messages rangés dans la mémoire : la tâche la plus fréquente, très cadrée. */
    extract: process.env.HEMY_EXTRACT_MODEL || process.env.HEMY_MODEL || "claude-sonnet-5-5",
    /** La revue du matin : un appel par jour, là où le raisonnement compte le plus. */
    review: process.env.HEMY_REVIEW_MODEL || process.env.HEMY_MODEL || "claude-opus-5-5",
  },
  timezone: process.env.HEMY_TIMEZONE || "Europe/Paris",
  userName: process.env.HEMY_USER_NAME || "moi",
  /** Le serveur Matrix et ses passerelles (dossier bridges/). Vide → messageries désactivées. */
  matrixUrl: process.env.MATRIX_HOMESERVER_URL || undefined,
  matrixToken: process.env.MATRIX_ACCESS_TOKEN || undefined,
  /** Les messages des conversations suivies sont effacés après ce nombre de jours. */
  messagesRetentionDays: Math.max(1, Number(process.env.HEMY_MESSAGES_RETENTION_DAYS || 30)),
};
