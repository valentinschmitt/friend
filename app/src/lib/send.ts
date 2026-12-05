import * as Clipboard from 'expo-clipboard';
import { Linking, Platform, Share } from 'react-native';
import type { Channel, Handles } from './api';

/** Indicatif utilisé pour les numéros écrits "06…" : la France par défaut. */
const DEFAULT_COUNTRY_CODE = '33';

/** "06 12 34 56 78" → "33612345678" (format attendu par WhatsApp). */
export function internationalDigits(phone: string): string {
  let digits = phone.replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits.slice(1);
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) digits = DEFAULT_COUNTRY_CODE + digits.slice(1);
  return digits;
}

export const CHANNEL_LABELS: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  telegram: 'Telegram',
  instagram: 'Instagram',
  messenger: 'Messenger',
};

/**
 * Comment ouvrir la bonne appli avec le message prêt.
 * WhatsApp, SMS et Telegram acceptent un texte pré-rempli. Instagram et Messenger non :
 * on copie le message, il n'y a plus qu'à le coller.
 */
export function sendTarget(channel: Channel, text: string, handles: Handles): { url: string; copyFirst: boolean } {
  const body = encodeURIComponent(text);
  const phone = handles.phone ?? '';
  switch (channel) {
    case 'whatsapp': {
      const number = internationalDigits(handles.whatsapp || phone);
      return { url: number ? `https://wa.me/${number}?text=${body}` : `whatsapp://send?text=${body}`, copyFirst: false };
    }
    case 'sms':
      // Android attend "?body=", iOS "&body=".
      return { url: `sms:${phone.replace(/\s/g, '')}${Platform.OS === 'ios' ? '&' : '?'}body=${body}`, copyFirst: false };
    case 'telegram':
      // Ouvre Telegram avec le texte prêt : il reste à choisir la conversation.
      return { url: `tg://msg?text=${body}`, copyFirst: false };
    case 'instagram':
      return {
        url: handles.instagram ? `https://ig.me/m/${handles.instagram.replace(/^@/, '')}` : 'https://www.instagram.com/direct/inbox/',
        copyFirst: true,
      };
    case 'messenger':
      return { url: handles.messenger ? `https://m.me/${handles.messenger}` : 'fb-messenger://', copyFirst: true };
  }
}

/**
 * Ouvre l'appli de messagerie avec le message. C'est toi qui appuies sur "envoyer" dans l'appli :
 * Hemy n'envoie jamais rien lui-même. Si l'appli n'est pas installée, on passe par le partage Android.
 */
export async function openInMessagingApp(channel: Channel, text: string, handles: Handles): Promise<'opened' | 'copied' | 'shared'> {
  const target = sendTarget(channel, text, handles);
  if (target.copyFirst) await Clipboard.setStringAsync(text);
  try {
    await Linking.openURL(target.url);
    return target.copyFirst ? 'copied' : 'opened';
  } catch {
    await Share.share({ message: text });
    return 'shared';
  }
}
