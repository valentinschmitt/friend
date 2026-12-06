import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { DraftCard } from '@/components/draft-card';
import { Button, Card, ErrorText, Muted, Text } from '@/components/ui';
import { api, type Review } from '@/lib/api';
import { allowExactAlarm, needsExactAlarm, notificationsAllowed, syncMorningNotifications } from '@/lib/morning';
import { morningStore } from '@/lib/settings';
import { useColors } from '@/lib/theme';

const longDate = (day: string) =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** La revue du matin : 2 ou 3 gestes proposés par Hemy pour la journée. */
export default function TodayScreen() {
  const c = useColors();
  const router = useRouter();
  const [review, setReview] = useState<Review | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ce qui empêcherait la notification d'arriver (ou à l'heure).
  const [notice, setNotice] = useState<'denied' | 'inexact' | null>(null);
  const autoPrepared = useRef(false);

  const prepare = useCallback(async (refresh: boolean) => {
    setPreparing(true);
    setError(null);
    try {
      setReview((await api.prepareReview(refresh)).review);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreparing(false);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const { review: current } = await api.review();
      setReview(current);
      setError(null);
      // Pas encore de revue aujourd'hui : on la prépare tout de suite (une fois par visite).
      if (!current && !autoPrepared.current) {
        autoPrepared.current = true;
        prepare(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }, [prepare]);

  const checkNotifications = useCallback(async () => {
    const { enabled } = await morningStore.get();
    if (!enabled) return setNotice(null);
    if (!(await notificationsAllowed())) return setNotice('denied');
    setNotice((await needsExactAlarm()) ? 'inexact' : null);
  }, []);

  useFocusEffect(
    useCallback(() => {
      autoPrepared.current = false;
      load();
      checkNotifications().catch(() => undefined);
    }, [load, checkNotifications]),
  );

  const day = review?.day ?? todayIso();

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
            await load();
            setRefreshing(false);
          }}
        />
      }>
      <View style={{ gap: 10 }}>
        <Text style={[styles.date, { color: c.muted }]}>{longDate(day)}</Text>
        <View style={[styles.rule, { backgroundColor: c.platinum }]} />
      </View>

      {notice === 'denied' && (
        <Card>
          <Muted>Les notifications de Hemy sont coupées : tu ne recevras pas la revue du matin.</Muted>
          <Button
            title="Les activer"
            small
            variant="secondary"
            onPress={async () => {
              const status = await syncMorningNotifications({ ask: true, force: true });
              if (status === 'denied') Linking.openSettings();
              checkNotifications();
            }}
          />
        </Card>
      )}
      {notice === 'inexact' && (
        <Card>
          <Muted>Pour recevoir la revue pile à l’heure, autorise Hemy dans « Alarmes et rappels ». Sans ça, Android peut la retarder.</Muted>
          <Button
            title="Autoriser"
            small
            variant="secondary"
            onPress={async () => {
              await allowExactAlarm().catch(() => false);
              checkNotifications();
            }}
          />
        </Card>
      )}

      {preparing && (
        <Card style={styles.preparing}>
          <ActivityIndicator color={c.platinum} />
          <Muted style={{ flex: 1 }}>Hemy passe ton cercle en revue… Ça prend une trentaine de secondes.</Muted>
        </Card>
      )}

      {!preparing && review && (
        <>
          <Text serif style={styles.intro}>
            {review.intro}
          </Text>
          {review.items.map((item, i) => (
            <View key={`${item.person_id}-${i}`} style={{ gap: 8 }}>
              <Card>
                <Pressable
                  onPress={() => router.push({ pathname: '/person/[id]', params: { id: item.person_id } })}
                  style={styles.personRow}>
                  <Text style={[styles.index, { color: c.platinum }]}>{String(i + 1).padStart(2, '0')}</Text>
                  <Text style={styles.person}>{item.person_name}</Text>
                </Pressable>
                <Text serif style={styles.action}>
                  {item.action}
                </Text>
                <Muted>{item.why}</Muted>
              </Card>
              {item.draft && item.draft.status !== 'discarded' && <DraftCard draft={{ ...item.draft, rationale: null }} />}
            </View>
          ))}
          <View style={{ alignItems: 'center', marginTop: 8 }}>
            <Button title="Refaire la revue" variant="ghost" small onPress={() => prepare(true)} />
          </View>
        </>
      )}

      {!preparing && loaded && !review && !error && <Muted>Pas encore de revue aujourd’hui.</Muted>}
      {!preparing && loaded && !review && error && <Button title="Préparer ma revue" onPress={() => prepare(false)} />}
      <ErrorText message={error} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 14 },
  date: { fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 1.6 },
  rule: { width: 32, height: 1 },
  intro: { fontSize: 24, lineHeight: 33, marginBottom: 6 },
  personRow: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  index: { fontSize: 12, fontWeight: '600', letterSpacing: 1 },
  person: { fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 1.4 },
  action: { fontSize: 19, lineHeight: 26 },
  preparing: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
