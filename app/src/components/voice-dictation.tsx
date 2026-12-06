import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from 'expo-router';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { dictationWords } from '@/lib/vocabulary';
import { useColors } from '@/lib/theme';
import { Text } from './ui';

/**
 * Dictée : la transcription se fait sur le téléphone (reconnaissance vocale d'Android),
 * l'audio ne part nulle part. Ce module a besoin de l'APK ou d'un development build
 * (il n'existe pas dans Expo Go) : les écrans le chargent avec un `require` protégé.
 *
 * Il n'y a qu'un micro pour toute l'appli : les événements natifs arrivent ici une seule fois
 * et ne vont qu'au champ qui a lancé la dictée. Changer d'écran ou envoyer le message l'arrête.
 *
 * La conversation à voix haute (écran « Parler à Hemy ») passe par le même micro, avec
 * `listenTurn` : elle écoute une réplique et rend la main après un court silence.
 */

type OnText = (text: string) => void;

interface Session {
  id: string;
  /** Ce qui était déjà écrit dans le champ au lancement : la dictée s'ajoute après. */
  base: string;
  /** Les phrases déjà terminées (en continu, Android les envoie une par une). */
  committed: string;
  onText: OnText;
  onError: (message: string) => void;
  /** À chaque résultat, partiel ou final (la conversation y règle son minuteur de silence). */
  onResult?: (isFinal: boolean) => void;
  /** Le micro s'est coupé de lui-même ou après `stop()` : les derniers mots sont arrivés. */
  onEnd?: () => void;
  /** La session a été interrompue (`abort`, autre micro lancé) : on ne garde rien. */
  onCancel?: () => void;
}

/** La dictée en cours, ou null. */
let session: Session | null = null;
/** Vrai entre le démarrage du micro et sa coupure effective. */
let running = false;
let whenEnded: (() => void) | null = null;
const subscribers = new Set<() => void>();

function subscribe(notify: () => void) {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

function setSession(next: Session | null, how: 'ended' | 'cancelled' = 'cancelled') {
  const previous = session;
  session = next;
  subscribers.forEach((notify) => notify());
  if (previous && previous !== next) (how === 'ended' ? previous.onEnd : previous.onCancel)?.();
}

/** Colle deux morceaux de texte avec une espace, sans en doubler. */
function join(a: string, b: string) {
  const left = a.trimEnd();
  const right = b.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

ExpoSpeechRecognitionModule.addListener('start', () => {
  running = true;
});

ExpoSpeechRecognitionModule.addListener('end', () => {
  running = false;
  setSession(null, 'ended');
  whenEnded?.();
  whenEnded = null;
});

ExpoSpeechRecognitionModule.addListener('result', (event) => {
  const s = session;
  if (!s) return; // dictée arrêtée (message envoyé, écran quitté) : on ignore les derniers mots
  const transcript = event.results[0]?.transcript ?? '';
  if (event.isFinal) {
    s.committed = join(s.committed, transcript);
    s.onText(join(s.base, s.committed));
  } else {
    s.onText(join(s.base, join(s.committed, transcript)));
  }
  s.onResult?.(event.isFinal);
});

ExpoSpeechRecognitionModule.addListener('error', (event) => {
  if (event.error === 'no-speech' || event.error === 'aborted') return;
  session?.onError(event.message || event.error);
});

/** Coupe le micro tout de suite, sans attendre ni écrire les derniers mots. */
export function stopDictation() {
  if (!session && !running) return;
  setSession(null);
  ExpoSpeechRecognitionModule.abort();
}

/** Attend que le micro soit vraiment coupé (au plus 1,5 s) avant d'en relancer un. */
function abortAndWait(): Promise<void> {
  if (!running) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 1500);
    whenEnded = () => {
      clearTimeout(timer);
      resolve();
    };
    setSession(null);
    ExpoSpeechRecognitionModule.abort();
  });
}

/** Vérifie que la reconnaissance vocale est là et que le micro est autorisé ; sinon, dit pourquoi. */
async function ensureMicrophone(): Promise<string | null> {
  if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
    return 'La reconnaissance vocale n’est pas disponible : installe ou active l’appli Google sur ce téléphone.';
  }
  const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
  return permission.granted ? null : 'Autorise le micro pour utiliser la voix.';
}

function startRecognition(contextualStrings: string[]) {
  ExpoSpeechRecognitionModule.start({
    lang: 'fr-FR',
    interimResults: true,
    continuous: true,
    addsPunctuation: true,
    // Les noms du cercle et le lexique des réglages : « Velotte » plutôt que « belote ».
    contextualStrings,
    // Sinon Android remplace certains mots par des étoiles.
    androidIntentOptions: { EXTRA_MASK_OFFENSIVE_WORDS: false },
  });
}

/** Silence après une phrase terminée avant de rendre la main à Hemy. */
const TURN_SILENCE_MS = 1800;
/** Filet de sécurité si une phrase commencée ne se termine jamais. */
const TURN_PARTIAL_MS = 5000;
/** Sans un mot pendant ce temps, on arrête d'écouter. */
const TURN_IDLE_MS = 20000;

/**
 * Écoute une réplique de la conversation à voix haute. Rend le texte dit, une chaîne vide si
 * rien n'a été entendu, ou null si l'écoute a été interrompue (`stopDictation`).
 * `onPartial` reçoit le texte au fil de la parole. `finishTurn` rend la main sans attendre le silence.
 */
export async function listenTurn(onPartial: (text: string) => void): Promise<string | null> {
  const problem = await ensureMicrophone();
  if (problem) throw new Error(problem);
  const [contextualStrings] = await Promise.all([dictationWords(), abortAndWait()]);

  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = '';
    const wait = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => ExpoSpeechRecognitionModule.stop(), ms);
    };
    setSession({
      id: TURN_ID,
      base: '',
      committed: '',
      onText: (text) => {
        latest = text;
        onPartial(text);
      },
      onResult: (isFinal) => wait(isFinal ? TURN_SILENCE_MS : TURN_PARTIAL_MS),
      onEnd: () => {
        clearTimeout(timer);
        resolve(latest.trim());
      },
      onCancel: () => {
        clearTimeout(timer);
        resolve(null);
      },
      onError: (message) => {
        clearTimeout(timer);
        reject(new Error(message)); // avant de couper : la promesse ne rendra pas autre chose
        setSession(null);
        ExpoSpeechRecognitionModule.abort();
      },
    });
    wait(TURN_IDLE_MS);
    startRecognition(contextualStrings);
  });
}

const TURN_ID = 'conversation';

/** Pendant `listenTurn` : rend la main tout de suite, avec ce qui a déjà été dit. */
export function finishTurn() {
  if (session?.id === TURN_ID) ExpoSpeechRecognitionModule.stop();
}

/**
 * `value` : le texte actuel du champ. `onText` reçoit le texte complet à y mettre
 * (ce qui était écrit avant + ce qui est dicté).
 */
function useDictation(value: string, onText: OnText) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // Toujours le texte et le callback du dernier rendu, lus au lancement et à chaque résultat.
  const latest = useRef({ value, onText });
  useLayoutEffect(() => {
    latest.current = { value, onText };
  });

  const listening = useSyncExternalStore(subscribe, () => session?.id === id);

  // Quitter l'écran (autre onglet, autre page) coupe la dictée qu'il avait lancée.
  useFocusEffect(
    useCallback(
      () => () => {
        if (session?.id === id) stopDictation();
      },
      [id],
    ),
  );
  useEffect(() => {
    // Prépare la liste des noms à reconnaître, pour que le micro démarre sans attendre.
    dictationWords().catch(() => undefined);
    return () => {
      if (session?.id === id) stopDictation();
    };
  }, [id]);

  async function toggle() {
    setError(null);
    if (listening) {
      // Arrêt demandé : on garde la session pour recevoir la fin de la phrase.
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    if (starting) return;
    setStarting(true);
    try {
      const problem = await ensureMicrophone();
      if (problem) {
        setError(problem);
        return;
      }
      const [contextualStrings] = await Promise.all([dictationWords(), abortAndWait()]);
      setSession({
        id,
        base: latest.current.value,
        committed: '',
        onText: (text) => latest.current.onText(text),
        onError: setError,
      });
      startRecognition(contextualStrings);
    } finally {
      setStarting(false);
    }
  }

  return { listening, error, toggle };
}

/** Le gros bouton de l'écran Noter. */
export default function VoiceDictation({ value, onText }: { value: string; onText: OnText }) {
  const c = useColors();
  const { listening, error, toggle } = useDictation(value, onText);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={listening ? 'Arrêter la dictée' : 'Dicter une note'}
        onPress={toggle}
        style={({ pressed }) => [
          styles.mic,
          { backgroundColor: listening ? c.danger : c.accent, borderColor: c.platinum },
          pressed && { opacity: 0.8 },
        ]}>
        <Ionicons name={listening ? 'stop' : 'mic'} size={34} color={c.accentText} />
      </Pressable>
      <Text style={[styles.hint, { color: error ? c.danger : c.muted }]}>
        {error ?? (listening ? 'Je t’écoute… appuie pour arrêter.' : 'Appuie pour dicter.')}
      </Text>
    </>
  );
}

/** Le petit micro de la discussion : le texte dicté s'ajoute à la zone de saisie. */
export function MicButton({
  value,
  onText,
  onError,
}: {
  value: string;
  onText: OnText;
  onError: (message: string | null) => void;
}) {
  const c = useColors();
  const { listening, error, toggle } = useDictation(value, onText);
  useEffect(() => {
    if (error) onError(error);
  }, [error, onError]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={listening ? 'Arrêter la dictée' : 'Dicter un message'}
      onPress={toggle}
      style={({ pressed }) => [
        styles.small,
        { backgroundColor: listening ? c.danger : c.card, borderColor: c.card },
        pressed && { opacity: 0.7 },
      ]}>
      <Ionicons name={listening ? 'stop' : 'mic-outline'} size={21} color={listening ? c.accentText : c.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mic: { width: 88, height: 88, borderRadius: 44, borderWidth: 3, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  hint: { textAlign: 'center', fontSize: 13, letterSpacing: 0.2 },
  small: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
