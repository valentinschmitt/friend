import * as Speech from 'expo-speech';

/**
 * La voix de Hemy : la synthèse vocale du téléphone (sur Android, celle de Google).
 * Rien ne part sur Internet en plus du texte que le serveur a déjà renvoyé. Pour une voix plus
 * naturelle, installe une voix française « améliorée » dans les réglages de synthèse vocale
 * d'Android : elle sera choisie d'office.
 */

let chosenVoice: Promise<string | undefined> | null = null;

/** La meilleure voix française du téléphone : fr-FR d'abord, qualité améliorée d'abord. */
function frenchVoice(): Promise<string | undefined> {
  chosenVoice ??= Speech.getAvailableVoicesAsync()
    .then((voices) => {
      const score = (v: Speech.Voice) =>
        (v.language.toLowerCase().replace('_', '-') === 'fr-fr' ? 2 : 0) + (v.quality === Speech.VoiceQuality.Enhanced ? 1 : 0);
      const french = voices.filter((v) => v.language.toLowerCase().startsWith('fr')).sort((a, b) => score(b) - score(a));
      return french[0]?.identifier;
    })
    .catch(() => undefined);
  return chosenVoice;
}

/** Ce qui se lit mal à voix haute : emoji, liens, restes de markdown. */
export function forSpeech(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, 'un lien')
    .replace(/[*_#`>~|]/g, '')
    .replace(/\p{Extended_Pictographic}️?/gu, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** Lit le texte. Rend « done » à la fin, « stopped » si on l'a coupé avec `stopSpeaking`. */
export async function speak(text: string): Promise<'done' | 'stopped'> {
  const clean = forSpeech(text).slice(0, Speech.maxSpeechInputLength);
  if (!clean) return 'done';
  const voice = await frenchVoice();
  return new Promise((resolve) => {
    Speech.speak(clean, {
      language: 'fr-FR',
      voice,
      onDone: () => resolve('done'),
      onStopped: () => resolve('stopped'),
      onError: () => resolve('done'),
    });
  });
}

export function stopSpeaking() {
  return Speech.stop();
}

/** À appeler en ouvrant l'écran : la liste des voix met parfois une seconde à venir. */
export function prepareVoice() {
  frenchVoice().catch(() => undefined);
}
