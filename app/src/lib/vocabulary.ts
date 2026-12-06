import { api } from './api';

/**
 * Les mots qui guident la dictée (noms du cercle + lexique des réglages), gardés en mémoire
 * pour ne pas retarder le démarrage du micro. Rafraîchis en arrière-plan à chaque dictée.
 */
let cache: string[] | null = null;
let pending: Promise<string[]> | null = null;

/** La reconnaissance vocale d'Android n'accepte qu'une liste courte : les plus utiles d'abord. */
const MAX_WORDS = 100;

export function refreshDictationWords(): Promise<string[]> {
  pending ??= api
    .vocabulary()
    .then(({ words, names }) => {
      cache = [...new Set([...words, ...names])].slice(0, MAX_WORDS);
      return cache;
    })
    .catch(() => cache ?? [])
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** La liste connue, sans attendre plus de `waitMs` le serveur si on ne l'a pas encore. */
export async function dictationWords(waitMs = 1200): Promise<string[]> {
  const fresh = refreshDictationWords();
  if (cache) return cache;
  return Promise.race([fresh, new Promise<string[]>((resolve) => setTimeout(() => resolve([]), waitMs))]);
}

/** Après une modification du lexique dans les réglages. */
export function setDictationWordsStale() {
  cache = null;
}
