import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation, useRouter } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Pressable, StyleSheet, View } from 'react-native';
import { DraftCard } from '@/components/draft-card';
import { ErrorText, Muted, Text, TextInput } from '@/components/ui';
import { api, type Draft } from '@/lib/api';
import { conversationStore } from '@/lib/settings';
import { radius, useColors } from '@/lib/theme';

// Le micro n'existe que dans l'APK ou un development build (pas dans Expo Go).
let Dictation: {
  MicButton: ComponentType<{ value: string; onText: (text: string) => void; onError: (message: string | null) => void }>;
  stopDictation: () => void;
} | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Dictation = require('@/components/voice-dictation');
} catch {
  Dictation = null;
}

interface Bubble {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  drafts?: Draft[];
}

const SUGGESTIONS = [
  'Qui devrais-je appeler cette semaine ?',
  'Qu’est-ce qui arrive bientôt ?',
  'Aide-moi à écrire un message à quelqu’un',
];

export default function ChatScreen() {
  const c = useColors();
  const navigation = useNavigation();
  const router = useRouter();
  const headerHeight = useHeaderHeight();
  const list = useRef<FlatList<Bubble>>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [waitingDrafts, setWaitingDrafts] = useState<Draft[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reprend la dernière conversation et les brouillons pas encore envoyés.
  useEffect(() => {
    (async () => {
      try {
        const id = await conversationStore.get();
        if (id) {
          const messages = await api.messages(id);
          setConversationId(id);
          setBubbles(messages.map((m) => ({ id: m.id, role: m.role, content: m.content })));
        }
        setWaitingDrafts(await api.drafts());
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  const newConversation = useCallback(async () => {
    Dictation?.stopDictation();
    setInput('');
    await conversationStore.set(null);
    setConversationId(null);
    setBubbles([]);
    setError(null);
  }, []);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerLeft: () => (
        <Pressable accessibilityLabel="Nouvelle conversation" onPress={newConversation} style={{ paddingHorizontal: 16 }}>
          <Ionicons name="create-outline" size={21} color={c.text} />
        </Pressable>
      ),
      headerRight: () => (
        <View style={{ flexDirection: 'row' }}>
          <Pressable accessibilityLabel="Parler à Hemy à voix haute" onPress={() => router.push('/talk')} style={{ paddingHorizontal: 10 }}>
            <Ionicons name="headset-outline" size={21} color={c.text} />
          </Pressable>
          <Pressable accessibilityLabel="Réglages" onPress={() => router.push('/settings')} style={{ paddingLeft: 10, paddingRight: 16 }}>
            <Ionicons name="settings-outline" size={21} color={c.text} />
          </Pressable>
        </View>
      ),
    });
  }, [navigation, newConversation, router, c.text]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || sending) return;
    Dictation?.stopDictation();
    setInput('');
    setError(null);
    setSending(true);
    setBubbles((b) => [...b, { id: `local-${Date.now()}`, role: 'user', content: message }]);
    try {
      const res = await api.chat(message, conversationId);
      if (res.conversation_id !== conversationId) {
        setConversationId(res.conversation_id);
        await conversationStore.set(res.conversation_id);
      }
      setBubbles((b) => [...b, { id: `hemy-${Date.now()}`, role: 'assistant', content: res.reply, drafts: res.drafts }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setInput(message);
      setBubbles((b) => b.slice(0, -1));
    } finally {
      setSending(false);
    }
  }

  const shownDraftIds = new Set(bubbles.flatMap((b) => b.drafts?.map((d) => d.id) ?? []));
  const orphanDrafts = waitingDrafts.filter((d) => !shownDraftIds.has(d.id));

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <FlatList
        ref={list}
        data={bubbles}
        keyExtractor={(b) => b.id}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text serif style={styles.hello}>
              Salut.
            </Text>
            <View style={[styles.rule, { backgroundColor: c.platinum }]} />
            <Muted style={{ textAlign: 'center', marginBottom: 12 }}>
              Raconte-moi tes nouvelles, demande-moi qui appeler, ou fais-toi aider pour un message.
            </Muted>
            <Pressable
              onPress={() => router.push('/talk?tour=1')}
              style={({ pressed }) => [styles.suggestion, styles.talk, { backgroundColor: c.accent }, pressed && { opacity: 0.8 }]}>
              <Ionicons name="headset-outline" size={20} color={c.platinum} />
              <Text style={{ color: c.accentText, flex: 1, fontSize: 15, fontWeight: '500' }}>
                Faire le tour de mes relations, à voix haute
              </Text>
            </Pressable>
            {SUGGESTIONS.map((s) => (
              <Pressable
                key={s}
                onPress={() => send(s)}
                style={({ pressed }) => [styles.suggestion, { backgroundColor: c.card }, pressed && { opacity: 0.6 }]}>
                <Text style={{ flex: 1, fontSize: 15 }}>{s}</Text>
                <Ionicons name="arrow-forward" size={16} color={c.platinum} />
              </Pressable>
            ))}
          </View>
        }
        renderItem={({ item }) => (
          <View style={{ gap: 8 }}>
            <View
              style={[
                styles.bubble,
                item.role === 'user'
                  ? { alignSelf: 'flex-end', backgroundColor: c.bubbleMe, borderBottomRightRadius: 6 }
                  : { alignSelf: 'flex-start', backgroundColor: c.bubbleHemy, borderBottomLeftRadius: 6 },
              ]}>
              <Text style={[styles.bubbleText, { color: item.role === 'user' ? c.bubbleMeText : c.text }]}>{item.content}</Text>
            </View>
            {item.drafts?.map((d) => <DraftCard key={d.id} draft={d} />)}
          </View>
        )}
        ListFooterComponent={
          <View style={{ gap: 8 }}>
            {orphanDrafts.length > 0 && <Muted>Brouillons en attente</Muted>}
            {orphanDrafts.map((d) => (
              <DraftCard key={d.id} draft={d} onDone={() => setWaitingDrafts((w) => w.filter((x) => x.id !== d.id))} />
            ))}
            {sending && (
              <View style={styles.thinking}>
                <ActivityIndicator color={c.platinum} />
                <Muted>Hemy réfléchit…</Muted>
              </View>
            )}
            <ErrorText message={error} />
          </View>
        }
      />
      <View style={[styles.composer, { borderTopColor: c.border, backgroundColor: c.background }]}>
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder="Écris ou dicte à Hemy…"
          multiline
          style={[styles.input, { backgroundColor: c.card, borderColor: c.card }]}
        />
        {Dictation && (
          <Dictation.MicButton value={input} onText={setInput} onError={setError} />
        )}
        <Pressable
          accessibilityLabel="Envoyer à Hemy"
          onPress={() => send(input)}
          disabled={sending || !input.trim()}
          style={[styles.send, { backgroundColor: c.accent, opacity: sending || !input.trim() ? 0.25 : 1 }]}>
          <Ionicons name="arrow-up" size={22} color={c.accentText} />
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  list: { padding: 20, gap: 14, flexGrow: 1 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'stretch', gap: 10, paddingVertical: 32 },
  hello: { fontSize: 40, lineHeight: 52, textAlign: 'center' },
  rule: { width: 32, height: 1, alignSelf: 'center', marginBottom: 6 },
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: radius.field, paddingHorizontal: 16, paddingVertical: 14 },
  talk: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  bubble: { maxWidth: '85%', borderRadius: radius.bubble, paddingHorizontal: 16, paddingVertical: 11 },
  bubbleText: { fontSize: 16, lineHeight: 23 },
  thinking: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, borderRadius: 21, paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11, fontSize: 16, maxHeight: 140 },
  send: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
});
