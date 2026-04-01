import { randomUUID } from 'node:crypto';
import { getDb } from './db.js';
import type { ChatMessage } from '../screens/chat-screen.js';

/** Save a single message to the conversation_memory table. */
export function saveMessage(sessionId: string, message: ChatMessage): void {
  const db = getDb();
  const id = message.id ?? randomUUID();
  db.prepare(
    `INSERT OR REPLACE INTO conversation_memory
     (id, session_id, role, content, metadata)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, sessionId, message.role, message.content, JSON.stringify({ updatedAt: new Date().toISOString() }));
}

/** Upsert a message by id (useful for streaming updates). */
export function upsertMessage(sessionId: string, message: ChatMessage): void {
  const id = message.id ?? randomUUID();
  const db = getDb();
  const existing = db.prepare(
    "SELECT id FROM conversation_memory WHERE session_id = ? AND content LIKE ? AND role = ? ORDER BY created_at DESC LIMIT 1",
  ).get(sessionId, message.content.trimEnd() + '%', message.role) as { id: string } | undefined;

  if (existing) {
    db.prepare(
      "UPDATE conversation_memory SET content = ?, metadata = ? WHERE id = ?",
    ).run(message.content, JSON.stringify({ updatedAt: new Date().toISOString() }), existing.id);
  } else {
    saveMessage(sessionId, { ...message, id });
  }
}

/** Save an array of messages, replacing all messages for the given session. */
export function saveMessages(sessionId: string, messages: ChatMessage[]): void {
  const db = getDb();
  // Delete existing messages for this session
  db.prepare("DELETE FROM conversation_memory WHERE session_id = ?").run(sessionId);
  // Insert all messages in batch
  const stmt = db.prepare(
    "INSERT OR REPLACE INTO conversation_memory (id, session_id, role, content, metadata) VALUES (?, ?, ?, ?, ?)",
  );
  const insertMany = db.transaction((msgs: ChatMessage[]) => {
    for (const msg of msgs) {
      const id = msg.id ?? randomUUID();
      stmt.run(id, sessionId, msg.role, msg.content, JSON.stringify({ updatedAt: new Date().toISOString() }));
    }
  });
  insertMany(messages);
}

/** Load all messages for a given session, ordered by creation time. */
export function loadMessages(sessionId: string): ChatMessage[] {
  const db = getDb();
  const rows = db.prepare(
    "SELECT role, content, id FROM conversation_memory WHERE session_id = ? ORDER BY created_at ASC",
  ).all(sessionId) as { role: string; content: string; id: string }[];
  return rows.map((row) => ({
    role: row.role as ChatMessage['role'],
    content: row.content,
    id: row.id,
  }));
}

/** Get the most recent session ID that has messages, or null if none exist. */
export function getLatestSessionId(): string | null {
  const db = getDb();
  const row = db.prepare(
    "SELECT session_id FROM conversation_memory ORDER BY created_at DESC LIMIT 1",
  ).get() as { session_id: string } | undefined;
  return row?.session_id ?? null;
}

/** Get the count of messages in a session. */
export function getMessageCount(sessionId: string): number {
  const db = getDb();
  const row = db.prepare(
    "SELECT COUNT(*) as cnt FROM conversation_memory WHERE session_id = ?",
  ).get(sessionId) as { cnt: number };
  return row.cnt;
}

/** Clear all messages for a given session. */
export function clearMessages(sessionId: string): void {
  const db = getDb();
  db.prepare("DELETE FROM conversation_memory WHERE session_id = ?").run(sessionId);
}

/** Clear all messages across all sessions. */
export function clearAllMessages(): void {
  const db = getDb();
  db.prepare("DELETE FROM conversation_memory").run();
}
