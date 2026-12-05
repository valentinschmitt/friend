import Anthropic from "@anthropic-ai/sdk";

/**
 * Client Claude. Sans argument, il lit ANTHROPIC_API_KEY (ou la connexion `ant auth login`).
 *
 * `fallbacks: "default"` : si le modèle refuse une requête pour une raison de sécurité
 * (faux positif possible sur des sujets intimes, de santé…), l'API la rejoue d'elle-même
 * sur un modèle de secours au lieu de s'arrêter net.
 */
export const anthropic = new Anthropic();

export const FALLBACK_PARAMS = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
} as const;

export class RefusalError extends Error {
  constructor(category: string | null | undefined) {
    super(`Claude a refusé de traiter cette demande${category ? ` (${category})` : ""}.`);
  }
}
