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

const KEYS = {
  serverUrl: 'hemy.serverUrl',
  token: 'hemy.token',
  conversation: 'hemy.conversationId',
  morningEnabled: 'hemy.morning.enabled',
  morningTime: 'hemy.morning.time',
  morningAsked: 'hemy.morning.asked',
} as const;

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

/** La revue du matin : activée par défaut, à 6h30. */
export interface MorningSettings {
  enabled: boolean;
  /** "HH:MM" */
  time: string;
}

export const DEFAULT_MORNING_TIME = '06:30';

export const morningStore = {
  async get(): Promise<MorningSettings> {
    const [enabled, time] = await Promise.all([storage.get(KEYS.morningEnabled), storage.get(KEYS.morningTime)]);
    return { enabled: enabled !== '0', time: time || DEFAULT_MORNING_TIME };
  },
  async set(settings: MorningSettings): Promise<void> {
    await storage.set(KEYS.morningEnabled, settings.enabled ? '1' : '0');
    await storage.set(KEYS.morningTime, settings.time);
  },
  /** Vrai si on a déjà demandé l'autorisation des notifications au lancement. */
  async askedOnce(): Promise<boolean> {
    const asked = await storage.get(KEYS.morningAsked);
    if (!asked) await storage.set(KEYS.morningAsked, '1');
    return asked === '1';
  },
};
