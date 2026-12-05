import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Button, Card, ErrorText, Muted } from '@/components/ui';
import { api } from '@/lib/api';
import { getSettings, saveSettings } from '@/lib/settings';
import { useColors } from '@/lib/theme';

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
});
