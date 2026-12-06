import { useRouter } from 'expo-router';
import { useState, type ComponentType } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, ErrorText, Muted, Pill, Text, TextInput } from '@/components/ui';
import { api, ApiError, type NoteResult } from '@/lib/api';
import { radius, useColors } from '@/lib/theme';

// La dictée utilise un module natif absent d'Expo Go : on ne l'affiche que s'il est disponible
// (development build). Sinon, le micro du clavier Android fait très bien l'affaire.
let VoiceDictation: ComponentType<{ value: string; onText: (text: string) => void }> | null = null;
let stopDictation: () => void = () => undefined;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const dictation = require('@/components/voice-dictation');
  VoiceDictation = dictation.default;
  stopDictation = dictation.stopDictation;
} catch {
  VoiceDictation = null;
}

export default function NoteScreen() {
  const c = useColors();
  const router = useRouter();
  const [text, setText] = useState('');
  const [dictated, setDictated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<NoteResult | null>(null);
  const [error, setError] = useState<{ message: string; noteId?: string } | null>(null);

  async function save() {
    stopDictation();
    setSaving(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.addNote(text.trim(), dictated ? 'voice' : 'text'));
      setText('');
      setDictated(false);
    } catch (e) {
      setError({ message: e instanceof Error ? e.message : String(e), noteId: e instanceof ApiError ? e.noteId : undefined });
    } finally {
      setSaving(false);
    }
  }

  async function retry(noteId: string) {
    setSaving(true);
    setError(null);
    try {
      setResult(await api.retryNote(noteId));
      setText('');
    } catch (e) {
      setError({ message: e instanceof Error ? e.message : String(e), noteId });
    } finally {
      setSaving(false);
    }
  }

  const s = result?.summary;
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Text serif style={styles.title}>
          Qu’est-ce qui s’est passé ?
        </Text>
        <Muted>
          Raconte un échange, une nouvelle, une promesse… comme tu le dirais à un ami. Hemy s’occupe de ranger.
        </Muted>

        {VoiceDictation ? (
          <View style={{ gap: 8 }}>
            <VoiceDictation
              value={text}
              onText={(t) => {
                setText(t);
                setDictated(true);
              }}
            />
          </View>
        ) : null}

        <TextInput
          value={text}
          onChangeText={setText}
          multiline
          placeholder={'Ex. : « Café avec Léa ce matin. Elle commence chez Doctolib en janvier, un peu stressée. Je lui ai promis de lui prêter Sapiens. Son frère Tom se marie le 12 juin. »'}
          style={[styles.input, { backgroundColor: c.card, borderColor: c.card }]}
        />
        {!VoiceDictation && <Muted>Astuce : appuie sur le micro de ton clavier pour dicter.</Muted>}

        <Button title="Enregistrer" onPress={save} loading={saving} disabled={!text.trim()} />

        {error && (
          <Card>
            <ErrorText message={error.message} />
            {error.noteId && <Button title="Réessayer l’analyse" variant="secondary" small onPress={() => retry(error.noteId!)} />}
          </Card>
        )}

        {s && (
          <Card>
            <Text serif style={styles.resultTitle}>
              C’est noté.
            </Text>
            {s.people.length === 0 ? (
              <Muted>Je n’ai repéré personne dans cette note.</Muted>
            ) : (
              <View style={styles.people}>
                {s.people.map((p) => (
                  <Pressable key={p.id} onPress={() => router.push({ pathname: '/person/[id]', params: { id: p.id } })}>
                    <Pill label={p.isNew ? `${p.name} · nouveau` : p.name} tone="accent" />
                  </Pressable>
                ))}
              </View>
            )}
            {s.people
              .filter((p) => p.details?.length)
              .map((p) => (
                <Muted key={p.id}>
                  {p.name} : {p.details!.join(', ')}
                </Muted>
              ))}
            <Muted>
              {[
                s.facts && `${s.facts} fait${s.facts > 1 ? 's' : ''}`,
                s.interactions && `${s.interactions} échange${s.interactions > 1 ? 's' : ''}`,
                s.commitments && `${s.commitments} chose${s.commitments > 1 ? 's' : ''} à suivre`,
                s.relations && `${s.relations} lien${s.relations > 1 ? 's' : ''}`,
                s.completedCommitments && `${s.completedCommitments} engagement${s.completedCommitments > 1 ? 's' : ''} tenu${s.completedCommitments > 1 ? 's' : ''}`,
              ]
                .filter(Boolean)
                .join(' · ') ||
                (s.people.some((p) => p.isNew || p.details?.length) ? '' : 'Rien de nouveau à retenir.')}
            </Muted>
          </Card>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 16 },
  title: { fontSize: 26, lineHeight: 34 },
  input: { borderRadius: radius.card, padding: 18, minHeight: 180, fontSize: 16, lineHeight: 24, textAlignVertical: 'top' },
  resultTitle: { fontSize: 20, fontWeight: '600' },
  people: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
