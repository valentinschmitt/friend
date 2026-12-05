import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

/**
 * Adresse du serveur et jeton secret, rangés dans le coffre-fort du téléphone (SecureStore).
 * Valeurs par défaut possibles via app/.env : EXPO_PUBLIC_HEMY_SERVER_URL et EXPO_PUBLIC_HEMY_TOKEN.
 */
export interface Settings {
  serverUrl: string;
  token: string;
}

const KEYS = { serverUrl: 'hemy.serverUrl', token: 'hemy.token', conversation: 'hemy.conversationId' } as const;

const storage = {
  async get(key: string): Promise<string | null> {
    if (Platform.OS === 'web') return globalThis.localStorage?.getItem(key) ?? null;
    return SecureStore.getItemAsync(key);
  },
  async set(key: string, value: string | null): Promise<void> {
    if (Platform.OS === 'web') {
      if (value === null) globalThis.localStorage?.removeItem(key);
      else globalThis.localStorage?.setItem(key, value);
      return;
    }
    if (value === null) await SecureStore.deleteItemAsync(key);
    else await SecureStore.setItemAsync(key, value);
  },
};

/** En développement : le serveur tourne sur le même ordinateur que Metro, port 8787. */
function guessServerUrl(): string {
  const host = Constants.expoConfig?.hostUri?.split(':')[0];
  return host ? `http://${host}:8787` : '';
}

export async function getSettings(): Promise<Settings> {
  const [serverUrl, token] = await Promise.all([storage.get(KEYS.serverUrl), storage.get(KEYS.token)]);
  return {
    serverUrl: serverUrl || process.env.EXPO_PUBLIC_HEMY_SERVER_URL || guessServerUrl(),
    token: token || process.env.EXPO_PUBLIC_HEMY_TOKEN || '',
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await storage.set(KEYS.serverUrl, settings.serverUrl.trim().replace(/\/+$/, ''));
  await storage.set(KEYS.token, settings.token.trim());
}

export const conversationStore = {
  get: () => storage.get(KEYS.conversation),
  set: (id: string | null) => storage.set(KEYS.conversation, id),
};
