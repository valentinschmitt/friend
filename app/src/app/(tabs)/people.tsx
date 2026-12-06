import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Avatar, Card, ErrorText, Muted, Pill, SectionTitle, Text } from '@/components/ui';
import { api, type PersonSummary, type UpcomingItem } from '@/lib/api';
import { CIRCLES, COMMITMENT_LABELS, formatDate, sinceLabel, useColors } from '@/lib/theme';

type Sort = 'circle' | 'last_contact';

export default function PeopleScreen() {
  const c = useColors();
  const router = useRouter();
  const [sort, setSort] = useState<Sort>('circle');
  const [people, setPeople] = useState<PersonSummary[] | null>(null);
  const [upcoming, setUpcoming] = useState<UpcomingItem[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (s: Sort) => {
    try {
      const [p, u] = await Promise.all([api.people(s), api.upcoming(14)]);
      setPeople(p);
      setUpcoming(u);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load(sort);
    }, [load, sort]),
  );

  const open = (id: string) => router.push({ pathname: '/person/[id]', params: { id } });

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={
        <RefreshControl
          colors={[c.text]}
          tintColor={c.platinum}
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await load(sort);
            setRefreshing(false);
          }}
        />
      }>
      <ErrorText message={error} />

      {upcoming.length > 0 && (
        <>
          <SectionTitle>À venir</SectionTitle>
          <Card>
            {upcoming.map((u) => (
              <Pressable key={`${u.type}-${u.id}-${u.date}`} onPress={() => open(u.person_id)} style={styles.upcoming}>
                <Text style={[styles.date, { color: u.overdue ? c.danger : c.text }]}>{formatDate(u.date)}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '600', fontSize: 15 }}>
                    {u.person_name} · {COMMITMENT_LABELS[u.kind] ?? u.kind}
                  </Text>
                  <Muted>{u.description}</Muted>
                </View>
              </Pressable>
            ))}
          </Card>
        </>
      )}

      <View style={styles.sortRow}>
        <SectionTitle>Tes proches</SectionTitle>
        <View style={{ flexDirection: 'row', gap: 6 }}>
          {(['circle', 'last_contact'] as const).map((s) => (
            <Pressable key={s} onPress={() => setSort(s)}>
              <Pill label={s === 'circle' ? 'Par cercle' : 'À recontacter'} tone={sort === s ? 'selected' : 'neutral'} />
            </Pressable>
          ))}
        </View>
      </View>

      {people?.length === 0 && (
        <Muted>Personne pour l’instant. Dicte une première note dans l’onglet Noter, ou raconte tes nouvelles à Hemy.</Muted>
      )}

      {people?.map((p) => (
        <Pressable key={p.id} onPress={() => open(p.id)}>
          <Card style={styles.row}>
            <Avatar name={p.name} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text serif style={styles.name}>
                {p.name}
              </Text>
              <Muted>{[p.relationship, p.circle ? CIRCLES[p.circle] : null].filter(Boolean).join(' · ') || 'Lien à préciser'}</Muted>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              <Muted>{sinceLabel(p.days_since_contact)}</Muted>
              {p.open_commitments > 0 && <Pill label={`${p.open_commitments} à suivre`} tone="accent" />}
            </View>
          </Card>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 10 },
  upcoming: { flexDirection: 'row', gap: 12, paddingVertical: 4 },
  date: { width: 56, fontWeight: '600', fontSize: 13, letterSpacing: 0.3, paddingTop: 1 },
  sortRow: { gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14 },
  name: { fontSize: 18, fontWeight: '600' },
});
