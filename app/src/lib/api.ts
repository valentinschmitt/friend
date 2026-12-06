import { getSettings } from './settings';

// ── Types renvoyés par le serveur (voir server/src/memory/*.ts) ──────────────

export type Channel = 'whatsapp' | 'sms' | 'telegram' | 'instagram' | 'messenger';
export type Handles = Partial<Record<'phone' | Channel, string>>;

export interface PersonSummary {
  id: string;
  name: string;
  aliases: string[];
  relationship: string | null;
  circle: number | null;
  last_contact_at: string | null;
  days_since_contact: number | null;
  open_commitments: number;
}

export interface PersonProfile extends PersonSummary {
  birthday: string | null;
  handles: Handles;
  facts: { id: string; category: string; content: string; happened_on: string | null; created_at: string }[];
  relations: { id: string; other_id: string; other_name: string; kind: string; description: string | null }[];
  interactions: { id: string; occurred_at: string; channel: string; summary: string; tone: number | null; with: string[] }[];
  commitments: { id: string; kind: string; owner: string; description: string; due_date: string | null; status: string }[];
}

export interface UpcomingItem {
  type: 'commitment' | 'birthday';
  id: string;
  person_id: string;
  person_name: string;
  date: string | null;
  kind: string;
  description: string;
  overdue: boolean;
}

export interface Draft {
  id: string;
  person_id: string;
  person_name: string;
  handles: Handles;
  channel: Channel;
  content: string;
  rationale: string | null;
  status: 'pending' | 'sending' | 'sent' | 'discarded';
  /** Une conversation de cette messagerie est reliée à la personne : Hemy peut envoyer, sur ton appui. Absent sur un ancien serveur. */
  bridged?: boolean;
}

/** Une conversation d'une messagerie, vue à travers le serveur Matrix et ses passerelles. */
export interface MessagingChannel {
  room_id: string;
  network: Channel | string;
  name: string | null;
  is_group: boolean;
  person_id: string | null;
  person_name: string | null;
  follow: boolean;
  last_message_at: string | null;
  last_from_me: boolean | null;
  pending_messages: number;
}

export type MessagingStatus =
  | { enabled: false; channels: [] }
  | { enabled: true; user_id: string | null; synced_at: string | null; retention_days: number; channels: MessagingChannel[] };

/** La revue du matin : 2 ou 3 gestes proposés par Hemy pour la journée. */
export interface Review {
  day: string;
  intro: string;
  items: { person_id: string; person_name: string; action: string; why: string; draft: Draft | null }[];
  created_at: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

export interface NoteResult {
  noteId: string;
  summary: {
    /** `details` : ce qui a été rangé sur la fiche (anniversaire, lien, cercle, surnoms). Absent sur un ancien serveur. */
    people: { id: string; name: string; isNew: boolean; details?: string[] }[];
    facts: number;
    relations: number;
    interactions: number;
    commitments: number;
    completedCommitments: number;
  };
}

// ── Client HTTP ──────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly noteId?: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { serverUrl, token } = await getSettings();
  if (!serverUrl || !token) throw new ApiError('Renseigne l’adresse du serveur et le jeton dans les réglages.', 0);

  let res: Response;
  try {
    res = await fetch(`${serverUrl}/api${path}`, {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(`Impossible de joindre le serveur (${serverUrl}). Est-il lancé, et sur le même réseau ?`, 0);
  }

  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = res.status === 401 ? 'Jeton refusé par le serveur : vérifie les réglages.' : (data.error ?? `Erreur ${res.status}`);
    throw new ApiError(message, res.status, data.noteId);
  }
  return data as T;
}

export const api = {
  addNote: (content: string, source: 'voice' | 'text') =>
    request<NoteResult>('/notes', { method: 'POST', body: { content, source } }),
  retryNote: (id: string) => request<NoteResult>(`/notes/${id}/retry`, { method: 'POST' }),

  people: (sort: 'circle' | 'name' | 'last_contact' = 'circle') => request<PersonSummary[]>(`/people?sort=${sort}`),
  person: (id: string) => request<PersonProfile>(`/people/${id}`),
  updatePerson: (id: string, patch: { circle?: number | null; relationship?: string | null; handles?: Handles }) =>
    request<PersonProfile>(`/people/${id}`, { method: 'PATCH', body: patch }),
  deletePerson: (id: string) => request<void>(`/people/${id}`, { method: 'DELETE' }),
  upcoming: (days = 14) => request<UpcomingItem[]>(`/upcoming?days=${days}`),

  /** `voice` : la réponse sera lue à voix haute (écran « Parler à Hemy »), Hemy la fait courte et parlée. */
  chat: (message: string, conversationId: string | null, voice = false) =>
    request<{ conversation_id: string; reply: string; drafts: Draft[] }>('/chat', {
      method: 'POST',
      body: { message, conversation_id: conversationId, ...(voice ? { voice: true } : {}) },
    }),
  messages: (conversationId: string) => request<ChatMessage[]>(`/conversations/${conversationId}/messages`),

  review: () => request<{ review: Review | null }>('/review'),
  prepareReview: (refresh = false) => request<{ review: Review }>('/review', { method: 'POST', body: { refresh } }),
  reviewTeasers: (days = 14) => request<{ day: string; body: string | null }[]>(`/review/upcoming?days=${days}`),

  /** Les mots que la dictée doit reconnaître : le lexique des réglages et les noms du cercle. */
  vocabulary: () => request<{ words: string[]; names: string[] }>('/vocabulary'),
  setVocabulary: (words: string[]) => request<{ words: string[] }>('/vocabulary', { method: 'PUT', body: { words } }),

  drafts: () => request<Draft[]>('/drafts'),
  draftSent: (id: string, content: string) => request<Draft>(`/drafts/${id}/sent`, { method: 'POST', body: { content } }),
  draftDiscard: (id: string) => request<void>(`/drafts/${id}/discard`, { method: 'POST' }),
  /** Envoi par la passerelle : le message part de ton compte, sans ouvrir l'appli de messagerie. */
  draftSendDirect: (id: string, content: string) => request<Draft>(`/drafts/${id}/send`, { method: 'POST', body: { content } }),

  messaging: () => request<MessagingStatus>('/messaging'),
  syncMessaging: (digest = false) =>
    request<{ channels: MessagingChannel[]; digest: { digested: number; failed: number; remaining: number } }>('/messaging/sync', {
      method: 'POST',
      body: { digest },
    }),
  updateChannel: (roomId: string, patch: { follow?: boolean; person_id?: string | null }) =>
    request<MessagingChannel>(`/messaging/channels/${encodeURIComponent(roomId)}`, { method: 'PATCH', body: patch }),
};
