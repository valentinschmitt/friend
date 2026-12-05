import { useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, type Draft } from '@/lib/api';
import { CHANNEL_LABELS, openInMessagingApp } from '@/lib/send';
import { useColors } from '@/lib/theme';
import { Button, Card, ErrorText, Muted } from './ui';

/**
 * Un brouillon proposé par Hemy. Tu peux le retoucher ; "Envoyer" ouvre l'appli de messagerie
 * avec le texte prêt, et c'est toi qui envoies.
 */
export function DraftCard({ draft, onDone }: { draft: Draft; onDone?: (status: 'sent' | 'discarded') => void }) {
  const c = useColors();
  const [text, setText] = useState(draft.content);
  const [status, setStatus] = useState<Draft['status']>(draft.status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const how = await openInMessagingApp(draft.channel, text, draft.handles);
      await api.draftSent(draft.id, text);
      setStatus('sent');
      onDone?.('sent');
      if (how === 'copied') Alert.alert('Message copié', `Colle-le dans la conversation ${CHANNEL_LABELS[draft.channel]}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    setBusy(true);
    try {
      await api.draftDiscard(draft.id);
      setStatus('discarded');
      onDone?.('discarded');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (status === 'discarded') return null;

  return (
    <Card style={{ borderColor: c.accent }}>
      <Text style={[styles.title, { color: c.text }]}>
        ✉️ Pour {draft.person_name} · {CHANNEL_LABELS[draft.channel]}
      </Text>
      {draft.rationale ? <Muted>{draft.rationale}</Muted> : null}
      <TextInput
        value={text}
        onChangeText={setText}
        multiline
        editable={status === 'pending'}
        style={[styles.input, { color: c.text, borderColor: c.border, backgroundColor: c.background }]}
      />
      <ErrorText message={error} />
      {status === 'sent' ? (
        <Text style={{ color: c.success, fontWeight: '600' }}>Envoyé ✓</Text>
      ) : (
        <View style={styles.row}>
          <Button title="Envoyer" onPress={send} loading={busy} small />
          <Button title="Ignorer" onPress={discard} variant="ghost" disabled={busy} small />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 15, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: 12, padding: 10, fontSize: 15, lineHeight: 21, minHeight: 96, textAlignVertical: 'top' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
});
