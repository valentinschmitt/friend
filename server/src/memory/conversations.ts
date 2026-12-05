import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { Db } from "../db/client.js";

export interface StoredMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

export async function ensureConversation(db: Db, id?: string | null): Promise<string> {
  if (id) {
    const [found] = await db.query<{ id: string }>(`SELECT id FROM conversations WHERE id = $1`, [id]).catch(() => []);
    if (found) return found.id;
  }
  const [created] = await db.query<{ id: string }>(`INSERT INTO conversations DEFAULT VALUES RETURNING id`);
  return created!.id;
}

export async function listMessages(db: Db, conversationId: string): Promise<StoredMessage[]> {
  return db.query<StoredMessage>(
    `SELECT id, role, content, created_at FROM chat_messages WHERE conversation_id = $1 ORDER BY created_at, id`,
    [conversationId],
  );
}

/**
 * L'historique envoyé à Claude : les derniers échanges, texte seulement. Hemy relit la mémoire
 * avec ses outils plutôt que de se fier à de vieux résultats d'outils.
 */
export async function historyForModel(db: Db, conversationId: string, maxMessages = 40): Promise<BetaMessageParam[]> {
  const messages = (await listMessages(db, conversationId)).slice(-maxMessages);
  while (messages[0]?.role === "assistant") messages.shift(); // le premier message doit venir de l'utilisateur
  return messages.map((m) => ({ role: m.role, content: m.content }));
}

export async function appendExchange(db: Db, conversationId: string, userMessage: string, reply: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query(`INSERT INTO chat_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`, [
      conversationId,
      userMessage,
    ]);
    await tx.query(`INSERT INTO chat_messages (conversation_id, role, content) VALUES ($1, 'assistant', $2)`, [
      conversationId,
      reply,
    ]);
  });
}

export interface ConversationSummary {
  id: string;
  created_at: string;
  updated_at: string;
  message_count: number;
  preview: string | null;
}

/** Les conversations récentes, la plus active en premier, avec le début du premier message. */
export async function listConversations(db: Db, limit = 30): Promise<ConversationSummary[]> {
  return db.query<ConversationSummary>(
    `SELECT c.id, c.created_at,
            COALESCE(max(m.created_at), c.created_at) AS updated_at,
            count(m.id)::int AS message_count,
            left((SELECT content FROM chat_messages f WHERE f.conversation_id = c.id AND f.role = 'user'
                  ORDER BY f.created_at, f.id LIMIT 1), 120) AS preview
       FROM conversations c
       LEFT JOIN chat_messages m ON m.conversation_id = c.id
      GROUP BY c.id
      ORDER BY updated_at DESC
      LIMIT $1`,
    [limit],
  );
}
