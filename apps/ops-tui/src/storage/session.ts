import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { ChatMessage } from '../screens/chat-screen.js';
import {
  saveMessages as saveMessagesDb,
  loadMessages as loadMessagesDb,
  clearMessages as clearMessagesDb,
  getLatestSessionId,
} from './messages.js';

// JSON file for fast warm-start detection (shows the restore prompt)
const sessionDir = path.join(os.homedir(), '.wechat-toolkit', 'ops-tui', 'sessions');
const sessionFile = path.join(sessionDir, 'current.json');

let currentSessionId: string | null = null;

/** Resolve or create a persistent session ID. */
function resolveSessionId(): string {
  if (currentSessionId) return currentSessionId;
  // If there's an existing session in SQLite, reuse it
  const existing = getLatestSessionId();
  currentSessionId = existing ?? `session-${Date.now()}`;
  return currentSessionId;
}

/** Get the active session ID. */
export function getActiveSessionId(): string {
  return resolveSessionId();
}

export function setActiveSessionId(id: string): void {
  currentSessionId = id;
}

export function resetSessionId(): void {
  currentSessionId = null;
}

export type SessionData = {
  sessionId: string;
  messages: ChatMessage[];
  savedAt: string;
};

/** Save session to both SQLite and JSON file (JSON for fast warm-start detection). */
export async function saveSession(messages: ChatMessage[]): Promise<void> {
  const sessionId = resolveSessionId();
  // Persist to SQLite (authoritative store)
  saveMessagesDb(sessionId, messages);
  // Also persist to JSON file for fast warm-start detection
  await fs.mkdir(sessionDir, { recursive: true });
  const data: SessionData = { sessionId, messages, savedAt: new Date().toISOString() };
  await fs.writeFile(sessionFile, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

/** Load session: prefer JSON file for warm-start indicator, fall back to SQLite. */
export async function loadSession(): Promise<SessionData | null> {
  try {
    const raw = await fs.readFile(sessionFile, 'utf-8');
    const data = JSON.parse(raw) as Partial<SessionData>;
    if (!Array.isArray(data.messages)) return null;
    const sessionId = typeof data.sessionId === 'string' && data.sessionId.trim()
      ? data.sessionId
      : getLatestSessionId();
    if (!sessionId) return null;
    currentSessionId = sessionId;
    return {
      sessionId,
      messages: data.messages,
      savedAt: typeof data.savedAt === 'string' ? data.savedAt : new Date().toISOString(),
    };
  } catch {
    // Fall back to SQLite
    try {
      const sessionId = getLatestSessionId();
      if (!sessionId) return null;
      const messages = loadMessagesDb(sessionId);
      if (messages.length === 0) return null;
      currentSessionId = sessionId;
      return { sessionId, messages, savedAt: new Date().toISOString() };
    } catch {
      return null;
    }
  }
}

/** Clear session from both JSON file and SQLite. */
export async function clearSession(): Promise<void> {
  if (currentSessionId) {
    clearMessagesDb(currentSessionId);
  }
  resetSessionId();
  try {
    await fs.unlink(sessionFile);
  } catch {
    // already gone
  }
}
