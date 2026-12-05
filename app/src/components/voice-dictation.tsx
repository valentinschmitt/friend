import Ionicons from '@expo/vector-icons/Ionicons';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useColors } from '@/lib/theme';

/**
 * Dictée : la transcription se fait sur le téléphone (reconnaissance vocale d'Android),
 * l'audio ne part nulle part. Ce module a besoin de l'APK ou d'un development build
 * (il n'existe pas dans Expo Go) : les écrans le chargent avec un `require` protégé.
 */

type OnText = (text: string, isFinal: boolean) => void;

/** Vrai pendant qu'une dictée est en cours, quel que soit l'écran qui l'a lancée. */
let active = false;

/** Arrête la dictée en cours, par exemple quand on envoie le message. */
export function stopDictation() {
  if (active) ExpoSpeechRecognitionModule.stop();
}

function useDictation(onText: OnText) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // En mode continu, chaque phrase arrive séparément : on garde celles déjà terminées.
  const committed = useRef('');

  useSpeechRecognitionEvent('start', () => {
    active = true;
    setListening(true);
  });
  useSpeechRecognitionEvent('end', () => {
    active = false;
    setListening(false);
  });
  useSpeechRecognitionEvent('result', (event) => {
    const transcript = event.results[0]?.transcript ?? '';
    const full = `${committed.current}${committed.current && transcript ? ' ' : ''}${transcript}`;
    if (event.isFinal) committed.current = full;
    onText(full, event.isFinal);
  });
  useSpeechRecognitionEvent('error', (event) => {
    setListening(false);
    if (event.error !== 'no-speech' && event.error !== 'aborted') setError(event.message || event.error);
  });

  async function toggle() {
    setError(null);
    if (listening) {
      ExpoSpeechRecognitionModule.stop();
      return;
    }
    if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
      setError('La reconnaissance vocale n’est pas disponible : installe ou active l’appli Google sur ce téléphone.');
      return;
    }
    const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!permission.granted) {
      setError('Autorise le micro pour dicter.');
      return;
    }
    committed.current = '';
    ExpoSpeechRecognitionModule.start({ lang: 'fr-FR', interimResults: true, continuous: true, addsPunctuation: true });
  }

  return { listening, error, toggle };
}

/** Le gros bouton de l'écran Noter. */
export default function VoiceDictation({ onText }: { onText: OnText }) {
  const c = useColors();
  const { listening, error, toggle } = useDictation(onText);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={listening ? 'Arrêter la dictée' : 'Dicter une note'}
        onPress={toggle}
        style={({ pressed }) => [styles.mic, { backgroundColor: listening ? c.danger : c.accent }, pressed && { opacity: 0.7 }]}>
        <Ionicons name={listening ? 'stop' : 'mic'} size={38} color="#fff" />
      </Pressable>
      <Text style={[styles.hint, { color: error ? c.danger : c.muted }]}>
        {error ?? (listening ? 'Je t’écoute… appuie pour arrêter.' : 'Appuie pour dicter.')}
      </Text>
    </>
  );
}

/** Le petit micro de la discussion : le texte dicté remplit la zone de saisie. */
export function MicButton({ onText, onError }: { onText: OnText; onError: (message: string | null) => void }) {
  const c = useColors();
  const { listening, error, toggle } = useDictation(onText);
  useEffect(() => onError(error), [error, onError]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={listening ? 'Arrêter la dictée' : 'Dicter un message'}
      onPress={toggle}
      style={({ pressed }) => [
        styles.small,
        { backgroundColor: listening ? c.danger : c.background, borderColor: c.border },
        pressed && { opacity: 0.7 },
      ]}>
      <Ionicons name={listening ? 'stop' : 'mic-outline'} size={22} color={listening ? '#fff' : c.text} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mic: { width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  hint: { textAlign: 'center', fontSize: 14 },
  small: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
