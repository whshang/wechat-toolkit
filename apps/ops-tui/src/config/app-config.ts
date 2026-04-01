import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export type ApiCompatibility = 'anthropic-compatible';

export type ModelMetadata = {
  provider?: string;
  modelId?: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  reasoning?: boolean;
  toolCall?: boolean;
  inputModalities?: string[];
  outputModalities?: string[];
  lastUpdated?: string;
  source?: string;
};

export type OpsTuiConfig = {
  apiCompatibility: ApiCompatibility;
  baseUrl: string;
  apiKey: string;
  model: string;
  modelMetadata?: ModelMetadata;
  createdAt: string;
  updatedAt: string;
};

const configDir = path.join(os.homedir(), '.wechat-toolkit', 'ops-tui');
export const configPath = path.join(configDir, 'config.json');

export async function loadAppConfig(): Promise<OpsTuiConfig | null> {
  try {
    const raw = await fs.readFile(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as OpsTuiConfig & { apiCompatibility?: string };
    const normalized: OpsTuiConfig = {
      ...parsed,
      apiCompatibility: 'anthropic-compatible',
    };
    if (!normalized.baseUrl || !normalized.apiKey || !normalized.model) {
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

export async function saveAppConfig(input: Omit<OpsTuiConfig, 'createdAt' | 'updatedAt'>): Promise<OpsTuiConfig> {
  const existing = await loadAppConfig();
  const now = new Date().toISOString();
  const config: OpsTuiConfig = {
    ...input,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  await fs.mkdir(configDir, { recursive: true });
  await fs.writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf-8');
  return config;
}

export function maskSecret(secret: string): string {
  if (!secret) return '(empty)';
  if (secret.length <= 8) return `${secret.slice(0, 2)}***`;
  return `${secret.slice(0, 4)}...${secret.slice(-4)}`;
}
