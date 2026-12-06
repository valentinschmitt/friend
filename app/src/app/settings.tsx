import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Button, Card, ErrorText, Muted, SectionTitle } from '@/components/ui';
import { api } from '@/lib/api';
import {
  allowExactAlarm,
  formatTime,
  needsExactAlarm,
  parseTime,
  sendTestNotification,
  syncMorningNotifications,
  type MorningStatus,
} from '@/lib/morning';
import { getSettings, morningStore, saveSettings } from '@/lib/settings';
import { useColors } from '@/lib/theme';
import { setDictationWordsStale } from '@/lib/vocabulary';

/** Réglages de la revue du matin : activée ou non, à quelle heure, et ce qui pourrait la bloquer. */
function MorningSettings() {
  const c = useColors();
  const [enabled, setEnabled] = useState(true);
  const [time, setTime] = useState('');
  const [status, setStatus] = useState<MorningStatus | null>(null);
  const [inexact, setInexact] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function refresh() {
    setStatus(await syncMorningNotifications({ force: true }));
    setInexact(await needsExactAlarm());
  }

  useEffect(() => {
    (async () => {
      const m = await morningStore.get();
      setEnabled(m.enabled);
      setTime(m.time);
      setStatus(await syncMorningNotifications({ force: true }));
      setInexact(await needsExactAlarm());
    })().catch(() => undefined);
  }, []);

  async function save(next: { enabled: boolean; time: string }, ask = false) {
    setMessage(null);
    const parsed = parseTime(next.time);
    if (!parsed) {
      setMessage('Heure non comprise : écris par exemple 06:30.');
      return;
    }
    const clean = { enabled: next.enabled, time: formatTime(parsed) };
    setEnabled(clean.enabled);
    setTime(clean.time);
    await morningStore.set(clean);
    const result = await syncMorningNotifications({ ask, force: true });
    setStatus(result);
    if (result === 'on') setMessage(`C’est programmé : chaque jour à ${clean.time.replace(':', 'h')}.`);
  }

  if (Platform.OS === 'web') return null;

  return (
    <>
      <SectionTitle>Revue du matin</SectionTitle>
      <Card>
        <View style={styles.row}>
          <Text style={{ color: c.text, fontSize: 16, flex: 1 }}>Notification chaque matin</Text>
          <Switch value={enabled} onValueChange={(v) => save({ enabled: v, time }, v)} trackColor={{ true: c.accent }} />
        </View>
        {enabled && (
          <View style={styles.row}>
            <Muted style={{ flex: 1 }}>Heure</Muted>
            <TextInput
              value={time}
              onChangeText={setTime}
              onEndEditing={() => save({ enabled, time })}
              keyboardType="numbers-and-punctuation"
              maxLength={5}
              style={[styles.field, styles.time, { color: c.text, borderColor: c.border }]}
            />
          </View>
        )}
        {enabled && status === 'denied' && (
          <>
            <ErrorText message="Les notifications sont coupées pour Hemy." />
            <Button
              title="Les activer"
              small
              variant="secondary"
              onPress={async () => {
                const result = await syncMorningNotifications({ ask: true, force: true });
                if (result === 'denied') Linking.openSettings();
                setStatus(result);
              }}
            />
          </>
        )}
        {enabled && status === 'on' && inexact && (
          <>
            <Muted>Pour qu’elle tombe pile à l’heure, autorise Hemy dans « Alarmes et rappels ».</Muted>
            <Button
              title="Autoriser l’heure exacte"
              small
              variant="secondary"
              onPress={async () => {
                await allowExactAlarm().catch(() => false);
                refresh().catch(() => undefined);
              }}
            />
          </>
        )}
        {message && <Text style={{ color: c.success }}>{message}</Text>}
        {enabled && status === 'on' && (
          <Button
            title="M’envoyer un essai"
            small
            variant="ghost"
            onPress={async () => {
              await sendTestNotification();
              setMessage('Essai envoyé : la notification arrive dans 5 secondes.');
            }}
          />
        )}
      </Card>
    </>
  );
}

/** Les mots que la dictée comprend mal : un quartier, un surnom, un nom de famille rare… */
function VocabularySettings() {
  const c = useColors();
  const [text, setText] = useState('');
  const [names, setNames] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api
      .vocabulary()
      .then((v) => {
        setText(v.words.join(', '));
        setNames(v.names);
        setLoaded(true);
      })
      .catch(() => undefined);
  }, []);

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const { words } = await api.setVocabulary(text.split(/[,;\n]/));
      setText(words.join(', '));
      setDictationWordsStale();
      setMessage({ ok: true, text: words.length ? 'C’est noté ✓' : 'Lexique vidé.' });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) return null;

  return (
    <>
      <SectionTitle>Dictée</SectionTitle>
      <Card>
        <Muted>
          Les mots que la dictée comprend mal (un lieu, un surnom, un nom de famille…), séparés par des virgules. Elle s’en sert
          pour mieux les reconnaître, et Hemy pour corriger ceux qui seraient quand même mal transcrits.
        </Muted>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Ex. : Velotte, Chaprais, Mamoune"
          placeholderTextColor={c.muted}
          multiline
          autoCorrect={false}
          style={[styles.field, { color: c.text, borderColor: c.border, minHeight: 70, textAlignVertical: 'top' }]}
        />
        {names.length > 0 && (
          <Muted>
            Déjà reconnus d’office : les {names.length} nom{names.length > 1 ? 's' : ''} et surnoms de ton cercle.
          </Muted>
        )}
        <Button title="Enregistrer" small variant="secondary" onPress={save} loading={saving} />
        {message && (message.ok ? <Text style={{ color: c.success }}>{message.text}</Text> : <ErrorText message={message.text} />)}
      </Card>
    </>
  );
}

export default function SettingsScreen() {
  const c = useColors();
  const [serverUrl, setServerUrl] = useState('');
  const [token, setToken] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    getSettings().then((s) => {
      setServerUrl(s.serverUrl);
      setToken(s.token);
    });
  }, []);

  async function saveAndTest() {
    setTesting(true);
    setStatus(null);
    await saveSettings({ serverUrl, token });
    try {
      const people = await api.people();
      setStatus({ ok: true, message: `Connecté ✓ (${people.length} personne${people.length > 1 ? 's' : ''} en mémoire)` });
    } catch (e) {
      setStatus({ ok: false, message: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Card>
        <View style={{ gap: 4 }}>
          <Muted>Adresse du serveur Hemy</Muted>
          <TextInput
            value={serverUrl}
            onChangeText={setServerUrl}
            placeholder="http://192.168.1.20:8787"
            placeholderTextColor={c.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            style={[styles.field, { color: c.text, borderColor: c.border }]}
          />
        </View>
        <View style={{ gap: 4 }}>
          <Muted>Jeton secret (HEMY_API_TOKEN du serveur)</Muted>
          <TextInput
            value={token}
            onChangeText={setToken}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.field, { color: c.text, borderColor: c.border }]}
          />
        </View>
        <Button title="Enregistrer et tester" onPress={saveAndTest} loading={testing} />
        {status &&
          (status.ok ? <Text style={{ color: c.success }}>{status.message}</Text> : <ErrorText message={status.message} />)}
      </Card>
      <MorningSettings />
      <VocabularySettings />
      <SectionTitle>Messageries</SectionTitle>
      <Card>
        <Muted>WhatsApp, SMS, Telegram, Instagram, Messenger : choisis les conversations que Hemy peut lire.</Muted>
        <Button title="Gérer les messageries" variant="secondary" small onPress={() => router.push('/messaging')} />
      </Card>
      <Muted>
        Le jeton est rangé dans le coffre-fort chiffré du téléphone. Tes données restent sur ton serveur ; seules les notes et
        questions envoyées à Hemy passent par l’API de Claude.
      </Muted>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  field: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 10, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  time: { width: 80, textAlign: 'center' },
});
