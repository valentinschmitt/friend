import Anthropic from "@anthropic-ai/sdk";

/**
 * Client Claude. Sans argument, il lit ANTHROPIC_API_KEY (ou la connexion `ant auth login`).
 *
 * `fallbacks: "default"` : si le modèle refuse une requête pour une raison de sécurité
 * (faux positif possible sur des sujets intimes, de santé…), l'API la rejoue d'elle-même
 * sur un modèle de secours au lieu de s'arrêter net.
 */
export const anthropic = new Anthropic();

const FALLBACK_PARAMS = {
  betas: ["server-side-fallback-2026-07-01"],
  fallbacks: "default",
} as const;

/** Les paramètres de repli pour ce modèle. Haiku n'en a pas : il renvoie alors son refus tel quel. */
export function fallbackParams(model: string): { betas: string[]; fallbacks?: "default" } {
  if (model.includes("haiku")) return { betas: [] };
  return { betas: [...FALLBACK_PARAMS.betas], fallbacks: FALLBACK_PARAMS.fallbacks };
}

export class RefusalError extends Error {
  constructor(category: string | null | undefined) {
    super(`Claude a refusé de traiter cette demande${category ? ` (${category})` : ""}.`);
  }
}
