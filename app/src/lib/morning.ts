import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';
import { api } from './api';
import { DEFAULT_MORNING_TIME, morningStore } from './settings';

/**
 * Les notifications de la revue du matin sont programmées sur le téléphone lui-même, pour les
 * 14 prochains jours : elles tombent à l'heure exacte, même sans réseau, sans passer par un
 * service de notifications. Le texte annonce ce qui est daté ce jour-là (anniversaire, chose
 * à suivre…) ; la revue elle-même est préparée par le serveur pendant la nuit.
 * Le calendrier est refait à chaque ouverture de l'appli.
 */

export const MORNING_CHANNEL = 'revue-du-matin';
export const TODAY_URL = '/today';
const KIND = 'morning-review';
const DAYS_AHEAD = 14;
const GENERIC_BODY = 'Deux ou trois idées pour prendre soin de tes proches aujourd’hui.';

export type MorningStatus = 'on' | 'off' | 'denied' | 'unsupported';

/** "6h30", "06:30", "6.30" → { hour: 6, minute: 30 } */
export function parseTime(text: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2})\s*[:hH.]\s*(\d{2})?$/.exec(text.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  return hour < 24 && minute < 60 ? { hour, minute } : null;
}

export const formatTime = ({ hour, minute }: { hour: number; minute: number }) =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function ensureChannel() {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(MORNING_CHANNEL, {
    name: 'Revue du matin',
    description: 'Chaque matin, 2 ou 3 idées pour prendre soin de tes proches.',
    importance: AndroidImportance.HIGH,
  });
}

async function cancelMorning() {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(
    scheduled
      .filter((n) => n.content.data?.kind === KIND)
      .map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)),
  );
}

let running: Promise<MorningStatus> | null = null;
let lastSync = 0;
let lastStatus: MorningStatus = 'off';

/**
 * Refait le calendrier des notifications. `ask` : demander l'autorisation si besoin
 * ('first-time' : seulement si on ne l'a jamais demandée). `force` : ignorer le délai minimal
 * entre deux mises à jour.
 */
export function syncMorningNotifications(opts: { ask?: boolean | 'first-time'; force?: boolean } = {}): Promise<MorningStatus> {
  if (Platform.OS === 'web') return Promise.resolve('unsupported');
  if (running) return running;
  if (!opts.force && Date.now() - lastSync < 10 * 60_000) return Promise.resolve(lastStatus);
  running = (async (): Promise<MorningStatus> => {
    try {
      const settings = await morningStore.get();
      await cancelMorning();
      if (!settings.enabled) return 'off';
      const time = parseTime(settings.time) ?? parseTime(DEFAULT_MORNING_TIME)!;

      await ensureChannel();
      let { granted, canAskAgain } = await Notifications.getPermissionsAsync();
      const ask = opts.ask === 'first-time' ? !(await morningStore.askedOnce()) : !!opts.ask;
      if (!granted && canAskAgain && ask) ({ granted } = await Notifications.requestPermissionsAsync());
      if (!granted) return 'denied';

      // Sans réseau ou sans serveur, on programme quand même, avec le texte général.
      const teasers = await api.reviewTeasers(DAYS_AHEAD + 1).catch(() => []);
      const bodies = new Map(teasers.map((t) => [t.day, t.body]));
      const now = new Date();
      for (let i = 0; i <= DAYS_AHEAD; i++) {
        const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, time.hour, time.minute);
        if (date <= now) continue;
        await Notifications.scheduleNotificationAsync({
          content: {
            title: 'Ta revue du matin',
            body: bodies.get(localDay(date)) ?? GENERIC_BODY,
            data: { kind: KIND, url: TODAY_URL },
          },
          trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date, channelId: MORNING_CHANNEL },
        });
      }
      lastSync = Date.now();
      lastStatus = 'on';
      return 'on';
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Une notification d'essai dans 5 secondes, pour voir à quoi elle ressemble. */
export async function sendTestNotification(): Promise<void> {
  await ensureChannel();
  const [today] = await api.reviewTeasers(1).catch(() => []);
  await Notifications.scheduleNotificationAsync({
    content: { title: 'Ta revue du matin', body: today?.body ?? GENERIC_BODY, data: { url: TODAY_URL } },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 5, channelId: MORNING_CHANNEL },
  });
}

/**
 * Android 14 et plus n'autorisent pas d'office les alarmes à l'heure exacte : sans elles, la
 * notification peut arriver avec du retard. Vrai si l'autorisation manque.
 */
export async function needsExactAlarm(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  const { granted } = await Notifications.getExactAlarmPermissionsAsync();
  return !granted;
}

/** Ouvre le réglage Android « Alarmes et rappels », puis refait le calendrier. */
export async function allowExactAlarm(): Promise<boolean> {
  const { granted } = await Notifications.requestExactAlarmPermissionsAsync();
  if (granted) await syncMorningNotifications({ force: true });
  return granted;
}

export async function notificationsAllowed(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  return (await Notifications.getPermissionsAsync()).granted;
}
