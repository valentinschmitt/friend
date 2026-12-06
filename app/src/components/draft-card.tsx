import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { api, type Draft } from '@/lib/api';
import { CHANNEL_LABELS, openInMessagingApp } from '@/lib/send';
import { radius, useColors } from '@/lib/theme';
import { Button, Card, ErrorText, Muted, Text, TextInput } from './ui';

/**
 * Un brouillon proposé par Hemy. Tu peux le retoucher ; "Envoyer" ouvre l'appli de messagerie
 * avec le texte prêt, et c'est toi qui envoies.
 *
 * Si la conversation passe par les passerelles (messageries branchées), "Envoyer" envoie
 * directement depuis ton compte, après confirmation ; "Ouvrir…" garde l'ancien chemin.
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

  async function sendDirect() {
    setBusy(true);
    setError(null);
    try {
      await api.draftSendDirect(draft.id, text);
      setStatus('sent');
      onDone?.('sent');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function confirmDirect() {
    Alert.alert(
      `Envoyer à ${draft.person_name} ?`,
      `Le message part tout de suite sur ${CHANNEL_LABELS[draft.channel]}, depuis ton compte.`,
      [
        { text: 'Annuler', style: 'cancel' },
        { text: 'Envoyer', onPress: () => void sendDirect() },
      ],
    );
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
    <Card style={[styles.card, { backgroundColor: c.background, borderColor: c.platinum }]}>
      <View style={styles.titleRow}>
        <Ionicons name="mail-outline" size={16} color={c.platinum} />
        <Text style={styles.title}>
          Pour <Text serif style={styles.name}>{draft.person_name}</Text>
        </Text>
        <Text style={[styles.channel, { color: c.muted }]}>{CHANNEL_LABELS[draft.channel]}</Text>
      </View>
      {draft.rationale ? <Muted>{draft.rationale}</Muted> : null}
      <TextInput
        value={text}
        onChangeText={setText}
        multiline
        editable={status === 'pending'}
        style={[styles.input, { backgroundColor: c.card, borderColor: c.card }]}
      />
      <ErrorText message={error} />
      {status === 'sent' ? (
        <Text style={{ color: c.success, fontWeight: '600' }}>Envoyé</Text>
      ) : (
        <View style={styles.row}>
          {draft.bridged ? (
            <>
              <Button title="Envoyer" onPress={confirmDirect} loading={busy} small />
              <Button title={`Ouvrir ${CHANNEL_LABELS[draft.channel]}`} onPress={send} variant="secondary" disabled={busy} small />
            </>
          ) : (
            <Button title="Envoyer" onPress={send} loading={busy} small />
          )}
          <Button title="Ignorer" onPress={discard} variant="ghost" disabled={busy} small />
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 14, flex: 1 },
  name: { fontSize: 17, fontWeight: '600' },
  channel: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 1.2 },
  input: { borderRadius: radius.field, padding: 14, fontSize: 15, lineHeight: 22, minHeight: 96, textAlignVertical: 'top' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
});
