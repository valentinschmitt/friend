import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DraftCard } from '@/components/draft-card';
import { Button, Card, ErrorText, Muted } from '@/components/ui';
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
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await load();
            setRefreshing(false);
          }}
        />
      }>
      <Text style={[styles.date, { color: c.muted }]}>{longDate(day)}</Text>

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
          <ActivityIndicator color={c.accent} />
          <Muted style={{ flex: 1 }}>Hemy passe ton cercle en revue… Ça prend une trentaine de secondes.</Muted>
        </Card>
      )}

      {!preparing && review && (
        <>
          <Text style={[styles.intro, { color: c.text }]}>{review.intro}</Text>
          {review.items.map((item, i) => (
            <View key={`${item.person_id}-${i}`} style={{ gap: 8 }}>
              <Card>
                <Pressable onPress={() => router.push({ pathname: '/person/[id]', params: { id: item.person_id } })}>
                  <Text style={[styles.person, { color: c.accent }]}>{item.person_name}</Text>
                </Pressable>
                <Text style={[styles.action, { color: c.text }]}>{item.action}</Text>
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
  page: { padding: 16, gap: 12 },
  date: { fontSize: 14, fontWeight: '600', textTransform: 'capitalize' },
  intro: { fontSize: 20, lineHeight: 27, fontWeight: '600' },
  person: { fontSize: 14, fontWeight: '700' },
  action: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  preparing: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
