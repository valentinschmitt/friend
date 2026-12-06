import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { DraftCard } from '@/components/draft-card';
import { Button, ErrorText, Muted, Text } from '@/components/ui';
import { api, type Draft } from '@/lib/api';
import { prepareVoice, speak, stopSpeaking } from '@/lib/speech';
import { radius, useColors } from '@/lib/theme';

/**
 * Parler à Hemy : une conversation à voix haute, les mains libres.
 * Tu parles (dictée sur le téléphone), Hemy répond (synthèse vocale du téléphone), puis le micro
 * se rouvre tout seul. Toucher le bouton pendant qu'il parle le coupe pour lui répondre.
 *
 * `?tour=1` lance le tour du cercle : Hemy passe tes relations en revue une par une.
 */

// Le micro n'existe que dans l'APK ou un development build (pas dans Expo Go).
let Voice: { listenTurn: (onPartial: (text: string) => void) => Promise<string | null>; finishTurn: () => void; stopDictation: () => void } | null =
  null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Voice = require('@/components/voice-dictation');
} catch {
  Voice = null;
}

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';

interface Bubble {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  drafts?: Draft[];
}

const TOUR_KICKOFF = 'On fait le tour de mes relations ?';

const HINTS: Record<Phase, string> = {
  idle: 'Touche le micro pour parler.',
  listening: 'Je t’écoute… Une petite pause et je réponds.',
  thinking: 'Hemy réfléchit…',
  speaking: 'Touche pour lui couper la parole.',
};

export default function TalkScreen() {
  useKeepAwake();
  const c = useColors();
  const { tour } = useLocalSearchParams<{ tour?: string }>();
  const list = useRef<FlatList<Bubble>>(null);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [phase, setPhase] = useState<Phase>('idle');
  const [partial, setPartial] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const conversationId = useRef<string | null>(null);
  /** Faux quand l'écran est quitté ou mis en pause : plus rien ne s'enchaîne. */
  const active = useRef(true);

  async function listen() {
    if (!Voice) return;
    active.current = true;
    setError(null);
    setPartial('');
    setPhase('listening');
    let text: string | null;
    try {
      text = await Voice.listenTurn(setPartial);
    } catch (e) {
      setPhase('idle');
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    setPartial('');
    if (text === null || !active.current) return; // interrompu
    if (!text) {
      setPhase('idle');
      setError('Je n’ai rien entendu. Touche le micro quand tu veux reprendre.');
      return;
    }
    await send(text);
  }

  async function send(text: string) {
    active.current = true;
    setFailed(null);
    setError(null);
    setPhase('thinking');
    setBubbles((b) => [...b, { id: `me-${Date.now()}`, role: 'user', content: text }]);
    let reply: string;
    try {
      const res = await api.chat(text, conversationId.current, true);
      conversationId.current = res.conversation_id;
      reply = res.reply;
      setBubbles((b) => [...b, { id: `hemy-${Date.now()}`, role: 'assistant', content: res.reply, drafts: res.drafts }]);
    } catch (e) {
      setBubbles((b) => b.slice(0, -1));
      setFailed(text);
      setError(e instanceof Error ? e.message : String(e));
      setPhase('idle');
      return;
    }
    if (!active.current) return setPhase('idle'); // mis en pause pendant qu'il réfléchissait
    setPhase('speaking');
    const how = await speak(reply);
    if (how === 'stopped' || !active.current) return; // coupé : celui qui a coupé décide de la suite
    await listen();
  }

  const pause = useCallback(() => {
    active.current = false;
    Voice?.stopDictation();
    stopSpeaking().catch(() => undefined);
    setPartial('');
    setPhase((p) => (p === 'thinking' ? p : 'idle')); // la réponse en cours s'affichera, sans être lue
  }, []);

  // Démarrage, juste après le premier affichage : le tour du cercle si demandé, sinon le micro s'ouvre.
  useEffect(() => {
    prepareVoice();
    if (!Voice) return;
    const timer = setTimeout(() => (tour ? send(TOUR_KICKOFF) : listen()), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Quitter l'écran coupe le micro et la voix.
  useFocusEffect(useCallback(() => pause, [pause]));

  function onMainButton() {
    if (phase === 'idle') return listen();
    if (phase === 'listening') return Voice?.finishTurn();
    if (phase === 'speaking') {
      stopSpeaking().catch(() => undefined);
      return listen();
    }
  }

  if (!Voice) {
    return (
      <View style={[styles.center, { padding: 24 }]}>
        <Muted style={{ textAlign: 'center' }}>
          La conversation à voix haute a besoin de l’APK de Hemy ou d’un development build : le micro n’existe pas dans Expo Go.
        </Muted>
      </View>
    );
  }

  const icon = phase === 'listening' ? 'arrow-up' : phase === 'speaking' ? 'hand-left-outline' : 'mic';
  const label =
    phase === 'listening' ? 'J’ai fini de parler' : phase === 'speaking' ? 'Couper Hemy et répondre' : phase === 'thinking' ? 'Hemy réfléchit' : 'Parler';

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        data={bubbles}
        keyExtractor={(b) => b.id}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })}
        ListEmptyComponent={
          <View style={[styles.center, { gap: 14 }]}>
            <Text serif style={styles.hello}>
              À l’écoute.
            </Text>
            <View style={[styles.rule, { backgroundColor: c.platinum }]} />
            <Muted style={{ textAlign: 'center', marginBottom: 8 }}>
              Parle à Hemy comme au téléphone : raconte-lui tes nouvelles, ou passez ensemble tes relations en revue, une personne
              après l’autre.
            </Muted>
            <Button
              title="Faire le tour de mes relations"
              onPress={() => {
                pause();
                send(TOUR_KICKOFF);
              }}
            />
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
          partial ? (
            <View style={[styles.bubble, { alignSelf: 'flex-end', backgroundColor: c.bubbleMe, borderBottomRightRadius: 6, opacity: 0.45 }]}>
              <Text style={[styles.bubbleText, { color: c.bubbleMeText }]}>{partial}</Text>
            </View>
          ) : undefined
        }
      />

      <View style={[styles.controls, { borderTopColor: c.border, backgroundColor: c.background }]}>
        <ErrorText message={error} />
        {failed && <Button title="Renvoyer" onPress={() => send(failed)} />}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={onMainButton}
          disabled={phase === 'thinking'}
          style={({ pressed }) => [
            styles.main,
            { backgroundColor: phase === 'listening' ? c.danger : c.accent, borderColor: c.platinum },
            (pressed || phase === 'thinking') && { opacity: 0.8 },
          ]}>
          {phase === 'thinking' ? (
            <ActivityIndicator color={c.platinum} size="large" />
          ) : (
            <Ionicons name={icon} size={36} color={c.accentText} />
          )}
        </Pressable>
        <Text style={[styles.hint, { color: c.muted }]}>{HINTS[phase]}</Text>
        {(phase === 'listening' || phase === 'speaking') && (
          <Pressable accessibilityRole="button" onPress={pause} style={styles.pause}>
            <Text style={{ color: c.muted, textDecorationLine: 'underline' }}>Faire une pause</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: 20, gap: 14, flexGrow: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingVertical: 32 },
  hello: { fontSize: 36, lineHeight: 46, textAlign: 'center' },
  rule: { width: 32, height: 1 },
  bubble: { maxWidth: '85%', borderRadius: radius.bubble, paddingHorizontal: 16, paddingVertical: 11 },
  bubbleText: { fontSize: 16, lineHeight: 23 },
  controls: { alignItems: 'center', gap: 10, paddingTop: 18, paddingBottom: 28, paddingHorizontal: 20, borderTopWidth: StyleSheet.hairlineWidth },
  main: { width: 92, height: 92, borderRadius: 46, borderWidth: 3, alignItems: 'center', justifyContent: 'center' },
  hint: { textAlign: 'center', fontSize: 13, letterSpacing: 0.2 },
  pause: { padding: 4 },
});
