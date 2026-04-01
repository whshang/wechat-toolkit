import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { ChatMessage } from '../screens/chat-screen.js';

const sessionDir = path.join(os.homedir(), '.wechat-toolkit', 'ops-tui', 'sessions');
const sessionFile = path.join(sessionDir, 'current.json');

export type SessionData = {
  messages: ChatMessage[];
  savedAt: string;
};

export async function saveSession(messages: ChatMessage[]): Promise<void> {
  await fs.mkdir(sessionDir, { recursive: true });
  const data: SessionData = {
    messages,
    savedAt: new Date().toISOString(),
  };
  await fs.writeFile(sessionFile, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

export async function loadSession(): Promise<SessionData | null> {
  try {
    const raw = await fs.readFile(sessionFile, 'utf-8');
    const data = JSON.parse(raw) as SessionData;
    if (!Array.isArray(data.messages)) return null;
    return data;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  try {
    await fs.unlink(sessionFile);
  } catch {
    // already gone
  }
}
