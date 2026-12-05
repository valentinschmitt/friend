import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useColors } from '@/lib/theme';

/**
 * Bouton de dictée : la transcription se fait sur le téléphone (reconnaissance vocale d'Android),
 * l'audio ne part nulle part. `onText` reçoit le texte reconnu au fil de l'eau.
 *
 * Ce module a besoin d'un "development build" (pas d'Expo Go) : voir README.
 */
export default function VoiceDictation({ onText }: { onText: (text: string, isFinal: boolean) => void }) {
  const c = useColors();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Texte des phrases déjà terminées : en mode continu, chaque phrase arrive séparément.
  const committed = useRef('');

  useSpeechRecognitionEvent('start', () => setListening(true));
  useSpeechRecognitionEvent('end', () => setListening(false));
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
    const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!permission.granted) {
      setError('Autorise le micro pour dicter.');
      return;
    }
    committed.current = '';
    ExpoSpeechRecognitionModule.start({ lang: 'fr-FR', interimResults: true, continuous: true, addsPunctuation: true });
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={listening ? 'Arrêter la dictée' : 'Dicter une note'}
        onPress={toggle}
        style={({ pressed }) => [styles.mic, { backgroundColor: listening ? c.danger : c.accent }, pressed && { opacity: 0.7 }]}>
        <Text style={styles.micIcon}>{listening ? '■' : '🎙️'}</Text>
      </Pressable>
      <Text style={[styles.hint, { color: error ? c.danger : c.muted }]}>
        {error ?? (listening ? 'Je t’écoute… appuie pour arrêter.' : 'Appuie pour dicter.')}
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  mic: { width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  micIcon: { fontSize: 34, color: '#fff' },
  hint: { textAlign: 'center', fontSize: 14 },
});
