import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export type ApiCompatibility = 'anthropic-compatible';

export type ApiTestResult = {
  ok: boolean;
  status: number | null;
  message: string;
  model?: string;
};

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
  } catch (err) {
    // File not found or corrupt — no config yet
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

/**
 * Test an anthropic-compatible API endpoint before saving config.
 * Sends a minimal message to verify the key works at the given baseUrl.
 * Tries Anthropic `/v1/messages` first. If the base URL already ends with `/v1`,
 * strips it before appending to avoid double `/v1`. If a 404 is returned,
 * also tries OpenAI-compatible `/v1/chat/completions`.
 */
export async function testApiConnection(
  baseUrl: string,
  apiKey: string,
  model: string,
  timeoutMs = 15_000,
): Promise<ApiTestResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Normalize base URL: strip trailing slash.
  // Also strip trailing /v1 to allow adding it explicitly below.
  let sanitizedBaseUrl = baseUrl.trim().replace(/\/+$/, '');
  if (sanitizedBaseUrl.endsWith('/v1')) {
    sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -3);
  }

  const anthropicUrl = `${sanitizedBaseUrl}/v1/messages`;
  const anthropicBody = JSON.stringify({
    model,
    max_tokens: 4,
    messages: [{ role: 'user', content: 'Hi' }],
  });
  const anthropicHeaders = {
    'Content-Type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'prompt-caching-2024-07-31',
  };

  // Try Anthropic-compatible endpoint first
  const anthropicResult = await trySingleRequest(anthropicUrl, anthropicBody, anthropicHeaders, controller.signal);
  if (anthropicResult.status !== 404) {
    clearTimeout(timer);
    return anthropicResult;
  }

  // If Anthropic endpoint returned 404, try OpenAI-compatible endpoint
  const openAiUrl = `${sanitizedBaseUrl}/v1/chat/completions`;
  const openAiBody = JSON.stringify({
    model,
    max_tokens: 4,
    messages: [{ role: 'user', content: 'Hi' }],
  });
  const openAiHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };

  clearTimeout(timer);
  return trySingleRequest(openAiUrl, openAiBody, openAiHeaders, new AbortController().signal);
}

/**
 * Execute one POST request and return an ApiTestResult.
 */
async function trySingleRequest(
  url: string,
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<ApiTestResult> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers, body, signal });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('aborted') || message.includes('timeout')) {
      return { ok: false, status: null, message: 'Connection timed out (15s). Check the base URL and network.' };
    }
    return { ok: false, status: null, message: `Connection failed: ${message}` };
  }

  if (response.ok) {
    return { ok: true, status: response.status, message: 'API key is valid. Connection successful.' };
  }

  let details = '';
  try {
    const bodyText = await response.text();
    if (bodyText.length < 500) {
      details = ` (${bodyText})`;
    } else {
      details = ' (response body truncated)';
    }
  } catch {
    // ignore body parsing errors
  }

  switch (response.status) {
    case 401:
      return { ok: false, status: 401, message: `Authentication failed${details}. Check the API key.` };
    case 403:
      return { ok: false, status: 403, message: `Forbidden${details}. API key may lack permissions.` };
    case 404:
      return { ok: false, status: 404, message: `Not found${details}. Verify the base URL and model name.` };
    case 429:
      return { ok: true, status: 429, message: `Rate limited — key works but quota is exhausted${details}.` };
    default:
      return { ok: false, status: response.status, message: `Request failed: HTTP ${response.status}${details}` };
  }
}
