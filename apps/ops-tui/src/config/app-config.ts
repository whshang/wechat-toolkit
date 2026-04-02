import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export type ApiCompatibility = 'anthropic-compatible';

export type ApiTestResult = {
  ok: boolean;
  status: number | null;
  message: string;
  model?: string;
  endpointType?: 'anthropic' | 'openai';
  attemptedUrl?: string;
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

function extractErrorMessage(bodyText: string): string | null {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: string | { message?: string; type?: string; code?: string };
      message?: string;
    };
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error === 'object') {
      const pieces = [parsed.error.message, parsed.error.type, parsed.error.code].filter(Boolean);
      if (pieces.length > 0) return pieces.join(' · ');
    }
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // Ignore JSON parsing failures and fall back to raw text.
  }

  const compact = bodyText.trim().replace(/\s+/g, ' ');
  return compact ? compact.slice(0, 240) : null;
}

function buildFailureMessage(
  status: number,
  details: string | null,
  url: string,
  endpointType: 'anthropic' | 'openai',
): string {
  const endpointLabel = endpointType === 'anthropic' ? 'Anthropic-compatible endpoint' : 'OpenAI-compatible endpoint';
  const detailLine = details ? `\nDetails: ${details}` : '';

  switch (status) {
    case 400:
      return `${endpointLabel} rejected the request.${detailLine}\nAction: Check that the model name is valid for this backend and that the base URL points to the correct API root (${url}).`;
    case 401:
      return `${endpointLabel} rejected the API key.${detailLine}\nAction: Re-enter the API key in /setup and make sure it belongs to this backend.`;
    case 403:
      return `${endpointLabel} refused access.${detailLine}\nAction: Confirm this key has permission to use the selected model and endpoint.`;
    case 404:
      return `${endpointLabel} was not found at ${url}.${detailLine}\nAction: Check the base URL carefully. It should be the server root, not the full /messages or /chat/completions path.`;
    case 408:
      return `${endpointLabel} timed out.${detailLine}\nAction: Retry once. If it keeps happening, verify network reachability and server health.`;
    case 422:
      return `${endpointLabel} could not validate the request.${detailLine}\nAction: The model name is likely invalid for this backend. Re-run /setup and choose a model this server actually exposes.`;
    case 429:
      return `${endpointLabel} is reachable and the credentials look usable, but the server is rate limiting this test.${detailLine}\nAction: You can save this config now and retry after the limit resets.`;
    case 500:
    case 502:
    case 503:
    case 504:
      return `${endpointLabel} returned a server error (HTTP ${status}).${detailLine}\nAction: The config may still be correct. Retry shortly, or check the backend service status if this persists.`;
    default:
      return `${endpointLabel} returned HTTP ${status}.${detailLine}\nAction: Verify base URL, model, and API key, then retry the connection test.`;
  }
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
  const anthropicResult = await trySingleRequest(
    anthropicUrl,
    anthropicBody,
    anthropicHeaders,
    controller.signal,
    'anthropic',
  );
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
  return trySingleRequest(openAiUrl, openAiBody, openAiHeaders, new AbortController().signal, 'openai');
}

/**
 * Execute one POST request and return an ApiTestResult.
 */
async function trySingleRequest(
  url: string,
  body: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  endpointType: 'anthropic' | 'openai',
): Promise<ApiTestResult> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers, body, signal });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('aborted') || message.includes('timeout')) {
      return {
        ok: false,
        status: null,
        endpointType,
        attemptedUrl: url,
        message: `Connection timed out after 15s while calling ${url}.\nAction: Check the base URL, proxy settings, and network reachability, then retry.`,
      };
    }
    return {
      ok: false,
      status: null,
      endpointType,
      attemptedUrl: url,
      message: `Could not reach ${url}.\nDetails: ${message}\nAction: Check the base URL, DNS/network access, and whether the backend is running.`,
    };
  }

  if (response.ok) {
    return {
      ok: true,
      status: response.status,
      endpointType,
      attemptedUrl: url,
      message: `Connection successful. ${endpointType === 'anthropic' ? 'Anthropic-compatible' : 'OpenAI-compatible'} test request was accepted by ${url}.`,
    };
  }

  let details: string | null = null;
  try {
    const bodyText = await response.text();
    details = extractErrorMessage(bodyText);
  } catch {
    // ignore body parsing errors
  }

  return {
    ok: response.status === 429,
    status: response.status,
    endpointType,
    attemptedUrl: url,
    message: buildFailureMessage(response.status, details, url, endpointType),
  };
}
