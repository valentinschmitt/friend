import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Avatar, Button, Card, ErrorText, Muted, Pill, SectionTitle, Text, TextInput } from '@/components/ui';
import { api, type Handles, type PersonProfile } from '@/lib/api';
import { CHANNEL_LABELS } from '@/lib/send';
import { CIRCLES, COMMITMENT_LABELS, FACT_LABELS, formatDate, sinceLabel, useColors } from '@/lib/theme';

const HANDLE_FIELDS: { key: keyof Handles; label: string; placeholder: string }[] = [
  { key: 'phone', label: 'Téléphone', placeholder: '06 12 34 56 78' },
  { key: 'whatsapp', label: CHANNEL_LABELS.whatsapp, placeholder: 'Numéro WhatsApp si différent' },
  { key: 'telegram', label: CHANNEL_LABELS.telegram, placeholder: '@pseudo' },
  { key: 'instagram', label: CHANNEL_LABELS.instagram, placeholder: '@pseudo' },
  { key: 'messenger', label: CHANNEL_LABELS.messenger, placeholder: 'nom d’utilisateur Facebook' },
];

export default function PersonScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const c = useColors();
  const router = useRouter();
  const [person, setPerson] = useState<PersonProfile | null>(null);
  const [handles, setHandles] = useState<Handles>({});
  const [savingHandles, setSavingHandles] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .person(id)
      .then((p) => {
        if (cancelled) return;
        setPerson(p);
        setHandles(p.handles);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function setCircle(circle: number) {
    if (!person) return;
    try {
      setPerson(await api.updatePerson(person.id, { circle: person.circle === circle ? null : circle }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function saveHandles() {
    if (!person) return;
    setSavingHandles(true);
    try {
      setPerson(await api.updatePerson(person.id, { handles }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingHandles(false);
    }
  }

  function remove() {
    if (!person) return;
    const doDelete = async () => {
      await api.deletePerson(person.id);
      router.back();
    };
    if (Platform.OS === 'web') {
      doDelete();
      return;
    }
    Alert.alert(`Oublier ${person.name} ?`, 'Sa fiche, ses faits et ses échanges seront effacés.', [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Oublier', style: 'destructive', onPress: doDelete },
    ]);
  }

  if (!person) {
    return (
      <View style={styles.page}>
        <ErrorText message={error} />
      </View>
    );
  }

  const open = person.commitments.filter((x) => x.status === 'open');
  const handlesChanged = JSON.stringify(handles) !== JSON.stringify(person.handles);

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Stack.Screen options={{ title: '' }} />
      <ErrorText message={error} />

      <View style={styles.header}>
        <Avatar name={person.name} size={72} />
        <Text serif style={styles.name}>
          {person.name}
        </Text>
        <View style={[styles.rule, { backgroundColor: c.platinum }]} />
        <Muted style={{ textAlign: 'center' }}>
          {[person.relationship, person.aliases.length ? `dit·e ${person.aliases.join(', ')}` : null].filter(Boolean).join(' · ') ||
            'Lien à préciser'}
        </Muted>
        <Muted style={{ textAlign: 'center' }}>
          Dernier contact : {sinceLabel(person.days_since_contact)}
          {person.birthday ? ` · anniversaire le ${formatDate(person.birthday.length === 5 ? `2000-${person.birthday}` : person.birthday)}` : ''}
        </Muted>
      </View>

      <SectionTitle>Cercle</SectionTitle>
      <View style={styles.wrap}>
        {Object.entries(CIRCLES).map(([n, label]) => (
          <Pressable key={n} onPress={() => setCircle(Number(n))}>
            <Pill label={label} tone={person.circle === Number(n) ? 'accent' : 'neutral'} />
          </Pressable>
        ))}
      </View>

      {open.length > 0 && (
        <>
          <SectionTitle>À suivre</SectionTitle>
          <Card>
            {open.map((x) => (
              <View key={x.id} style={styles.line}>
                <Text style={styles.date}>{formatDate(x.due_date) || '—'}</Text>
                <Text style={{ color: c.text, flex: 1 }}>
                  {x.kind === 'a_suivre' ? '' : `${COMMITMENT_LABELS[x.kind] ?? x.kind}${x.kind === 'promesse' ? (x.owner === 'moi' ? ' (toi)' : ' (elle/lui)') : ''} : `}
                  {x.description}
                </Text>
              </View>
            ))}
          </Card>
        </>
      )}

      <SectionTitle>Ce que tu sais</SectionTitle>
      {person.facts.length === 0 ? (
        <Muted>Rien encore.</Muted>
      ) : (
        <Card>
          {person.facts.map((f) => (
            <View key={f.id} style={styles.line}>
              <Pill label={FACT_LABELS[f.category] ?? f.category} />
              <Text style={{ color: c.text, flex: 1 }}>{f.content}</Text>
            </View>
          ))}
        </Card>
      )}

      {person.relations.length > 0 && (
        <>
          <SectionTitle>Son entourage</SectionTitle>
          <Card>
            {person.relations.map((r) => (
              <Pressable key={r.id} onPress={() => router.push({ pathname: '/person/[id]', params: { id: r.other_id } })} style={styles.line}>
                <Text serif style={{ fontSize: 16, fontWeight: '600' }}>
                  {r.other_name}
                </Text>
                <Text style={{ color: c.muted, flex: 1 }}>{r.description ?? r.kind}</Text>
              </Pressable>
            ))}
          </Card>
        </>
      )}

      {person.interactions.length > 0 && (
        <>
          <SectionTitle>Vos derniers échanges</SectionTitle>
          <Card>
            {person.interactions.map((i) => (
              <View key={i.id} style={styles.line}>
                <Text style={[styles.date, { color: c.muted }]}>{formatDate(i.occurred_at)}</Text>
                <Text style={{ color: c.text, flex: 1 }}>
                  {i.summary}
                  {i.with.length ? ` (avec ${i.with.join(', ')})` : ''}
                </Text>
              </View>
            ))}
          </Card>
        </>
      )}

      <SectionTitle>Pour lui écrire</SectionTitle>
      <Card>
        {HANDLE_FIELDS.map((f) => (
          <View key={f.key} style={{ gap: 4 }}>
            <Muted>{f.label}</Muted>
            <TextInput
              value={handles[f.key] ?? ''}
              onChangeText={(v) => setHandles((h) => ({ ...h, [f.key]: v }))}
              placeholder={f.placeholder}
              autoCapitalize="none"
              keyboardType={f.key === 'phone' || f.key === 'whatsapp' ? 'phone-pad' : 'default'}
              style={{ fontSize: 15 }}
            />
          </View>
        ))}
        {handlesChanged && <Button title="Enregistrer" onPress={saveHandles} loading={savingHandles} small />}
      </Card>

      <Button title={`Oublier ${person.name}`} variant="ghost" onPress={remove} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 10, paddingBottom: 48 },
  header: { alignItems: 'center', gap: 6, paddingBottom: 6 },
  name: { fontSize: 32, lineHeight: 42, fontWeight: '600', textAlign: 'center', marginTop: 6 },
  rule: { width: 32, height: 1, marginVertical: 4 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  line: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', paddingVertical: 4 },
  date: { width: 56, fontSize: 13, fontWeight: '600', letterSpacing: 0.3, paddingTop: 1 },
});
