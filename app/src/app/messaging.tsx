import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Button, Card, ErrorText, Muted, Pill, SectionTitle } from '@/components/ui';
import { api, type MessagingChannel, type MessagingStatus, type PersonSummary } from '@/lib/api';
import { CHANNEL_LABELS } from '@/lib/send';
import { useColors } from '@/lib/theme';

const networkLabel = (network: string) => CHANNEL_LABELS[network as keyof typeof CHANNEL_LABELS] ?? network;

function lastMessageLabel(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  const days = Math.floor((Date.now() - date.getTime()) / 86_400_000);
  if (days < 1) return date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (days < 7) return date.toLocaleDateString('fr-FR', { weekday: 'short' });
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

/** Choisir la fiche à laquelle relier une conversation privée. */
function PersonPicker({
  channel,
  onPick,
  onClose,
}: {
  channel: MessagingChannel | null;
  onPick: (personId: string | null) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const [people, setPeople] = useState<PersonSummary[]>([]);
  const [query, setQuery] = useState('');

  const open = channel !== null;
  useEffect(() => {
    if (!open) return;
    api.people('name').then(setPeople).catch(() => undefined);
  }, [open]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? people.filter((p) => [p.name, ...p.aliases].some((n) => n.toLowerCase().includes(q))) : people;
  }, [people, query]);

  return (
    <Modal visible={channel !== null} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={[styles.modal, { backgroundColor: c.background }]}>
        <Text style={[styles.title, { color: c.text }]}>Qui est « {channel?.name ?? 'ce contact'} » ?</Text>
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Chercher une fiche"
          placeholderTextColor={c.muted}
          autoFocus
          style={[styles.field, { color: c.text, borderColor: c.border }]}
        />
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 2 }}>
          {shown.map((p) => (
            <Pressable key={p.id} onPress={() => onPick(p.id)} style={styles.pick}>
              <Text style={{ color: c.text, fontSize: 16 }}>{p.name}</Text>
              {p.relationship ? <Muted>{p.relationship}</Muted> : null}
            </Pressable>
          ))}
          {shown.length === 0 && <Muted>Aucune fiche ne correspond. Parle de cette personne à Hemy pour en créer une.</Muted>}
        </ScrollView>
        <View style={styles.row}>
          {channel?.person_id ? <Button title="Délier" variant="secondary" small onPress={() => onPick(null)} /> : null}
          <Button title="Fermer" variant="ghost" small onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

function ChannelRow({
  channel,
  onToggle,
  onLink,
}: {
  channel: MessagingChannel;
  onToggle: (follow: boolean) => void;
  onLink: () => void;
}) {
  const c = useColors();
  return (
    <View style={styles.channel}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: c.text, fontSize: 16, fontWeight: '600' }} numberOfLines={1}>
          {channel.name ?? 'Sans nom'}
        </Text>
        <View style={[styles.row, { gap: 6 }]}>
          <Pill label={networkLabel(channel.network)} />
          {channel.is_group ? <Pill label="groupe" /> : null}
          <Muted style={{ fontSize: 13 }}>{lastMessageLabel(channel.last_message_at)}</Muted>
        </View>
        {!channel.is_group && (
          <Pressable onPress={onLink} hitSlop={6}>
            <Text style={{ color: channel.person_id ? c.text : c.accent, fontSize: 14 }}>
              {channel.person_id ? `Fiche : ${channel.person_name}` : 'Relier à une fiche'}
            </Text>
          </Pressable>
        )}
        {channel.follow && channel.pending_messages > 0 && (
          <Muted style={{ fontSize: 13 }}>
            {channel.pending_messages} message{channel.pending_messages > 1 ? 's' : ''} pas encore lu{channel.pending_messages > 1 ? 's' : ''} par Hemy
          </Muted>
        )}
      </View>
      <Switch
        value={channel.follow}
        onValueChange={onToggle}
        trackColor={{ true: c.accent }}
        accessibilityLabel={`Hemy lit la conversation ${channel.name ?? ''}`}
      />
    </View>
  );
}

/**
 * Les conversations de tes messageries. Hemy ne lit que celles que tu choisis de suivre :
 * il en retient l'essentiel dans sa mémoire, et peut envoyer tes brouillons sur ton appui.
 */
export default function MessagingScreen() {
  const c = useColors();
  const [status, setStatus] = useState<MessagingStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [linking, setLinking] = useState<MessagingChannel | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await api.messaging());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const channels = status?.enabled ? status.channels : [];
  const replace = (next: MessagingChannel) =>
    setStatus((s) => (s?.enabled ? { ...s, channels: s.channels.map((ch) => (ch.room_id === next.room_id ? next : ch)) } : s));

  async function update(channel: MessagingChannel, patch: { follow?: boolean; person_id?: string | null }) {
    setError(null);
    if (patch.follow !== undefined) replace({ ...channel, follow: patch.follow }); // réponse immédiate à l'appui
    try {
      replace(await api.updateChannel(channel.room_id, patch));
    } catch (e) {
      replace(channel);
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function refresh(digest: boolean) {
    setError(null);
    setNotice(null);
    try {
      const result = await api.syncMessaging(digest);
      setStatus((s) => (s?.enabled ? { ...s, channels: result.channels, synced_at: new Date().toISOString() } : s));
      if (digest) {
        const { digested, failed, remaining } = result.digest;
        setNotice(
          digested === 0 && failed === 0
            ? 'Rien de neuf à lire pour l’instant : Hemy attend qu’une conversation se calme (45 minutes) avant de la lire.'
            : `${digested} conversation${digested > 1 ? 's' : ''} lue${digested > 1 ? 's' : ''}` +
                (failed ? `, ${failed} en échec (voir les notes)` : '') +
                (remaining ? `, ${remaining} au prochain passage` : '') +
                '.',
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const q = filter.trim().toLowerCase();
  const visible = q
    ? channels.filter((ch) => [ch.name, ch.person_name, networkLabel(ch.network)].some((t) => t?.toLowerCase().includes(q)))
    : channels;
  const followed = visible.filter((ch) => ch.follow);
  const others = visible.filter((ch) => !ch.follow);

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await (status?.enabled ? refresh(false) : load());
            setRefreshing(false);
          }}
        />
      }>
      <ErrorText message={error} />

      {status && !status.enabled && (
        <Card>
          <Text style={[styles.title, { color: c.text }]}>Messageries non branchées</Text>
          <Muted>
            Hemy lit WhatsApp, tes SMS, Telegram, Instagram et Messenger grâce à Matrix et aux passerelles mautrix. Elles tournent sur
            un petit serveur à toi : la marche à suivre est dans le dossier bridges/ du projet. Une fois installé, ajoute
            MATRIX_HOMESERVER_URL et MATRIX_ACCESS_TOKEN aux réglages du serveur de Hemy.
          </Muted>
        </Card>
      )}

      {status?.enabled && (
        <>
          <Card>
            <Muted>
              Hemy ne lit que les conversations que tu suis. Il en retient l’essentiel dans sa mémoire, puis efface les messages
              au bout de {status.retention_days} jours. Il n’envoie jamais rien sans ton appui.
            </Muted>
            <Muted style={{ fontSize: 13 }}>
              {status.user_id ?? 'Compte Matrix injoignable'}
              {status.synced_at ? ` · lu à ${new Date(status.synced_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : ''}
            </Muted>
            <Button
              title="Lire maintenant"
              variant="secondary"
              small
              loading={reading}
              onPress={async () => {
                setReading(true);
                await refresh(true);
                setReading(false);
              }}
            />
            {notice && <Text style={{ color: c.success }}>{notice}</Text>}
          </Card>

          {channels.length === 0 ? (
            <Muted>
              Aucune conversation pour l’instant. Connecte une messagerie depuis Element (voir bridges/README.md), puis tire vers le
              bas pour actualiser.
            </Muted>
          ) : (
            <TextInput
              value={filter}
              onChangeText={setFilter}
              placeholder="Chercher une conversation"
              placeholderTextColor={c.muted}
              style={[styles.field, { color: c.text, borderColor: c.border }]}
            />
          )}

          {followed.length > 0 && (
            <>
              <SectionTitle>Suivies par Hemy</SectionTitle>
              <Card>
                {followed.map((ch) => (
                  <ChannelRow key={ch.room_id} channel={ch} onToggle={(v) => update(ch, { follow: v })} onLink={() => setLinking(ch)} />
                ))}
              </Card>
            </>
          )}
          {others.length > 0 && (
            <>
              <SectionTitle>Autres conversations</SectionTitle>
              <Card>
                {others.map((ch) => (
                  <ChannelRow key={ch.room_id} channel={ch} onToggle={(v) => update(ch, { follow: v })} onLink={() => setLinking(ch)} />
                ))}
              </Card>
            </>
          )}
        </>
      )}

      <PersonPicker
        key={linking?.room_id ?? 'aucune'}
        channel={linking}
        onClose={() => setLinking(null)}
        onPick={(personId) => {
          if (linking) update(linking, { person_id: personId });
          setLinking(null);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  modal: { flex: 1, padding: 16, paddingTop: 24, gap: 12 },
  title: { fontSize: 17, fontWeight: '700' },
  field: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 10, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  channel: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  pick: { paddingVertical: 10 },
});
