import type { ModelMetadata } from './app-config.js';

type ModelsDevPayload = Record<string, {
  id?: string;
  name?: string;
  models?: Record<string, any>;
}>;

let cachedPayload: ModelsDevPayload | null = null;

async function fetchModelsPayload(): Promise<ModelsDevPayload> {
  if (cachedPayload) return cachedPayload;

  const response = await fetch('https://models.dev/api.json');
  if (!response.ok) {
    throw new Error(`models.dev request failed: ${response.status}`);
  }

  cachedPayload = (await response.json()) as ModelsDevPayload;
  return cachedPayload;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

function toMetadata(provider: string, modelId: string, model: any): ModelMetadata {
  return {
    provider,
    modelId,
    displayName: model?.name || modelId,
    contextWindow: model?.limit?.context,
    maxOutputTokens: model?.limit?.output,
    reasoning: model?.reasoning,
    toolCall: model?.tool_call,
    inputModalities: model?.modalities?.input,
    outputModalities: model?.modalities?.output,
    lastUpdated: model?.last_updated,
    source: 'models.dev',
  };
}

export async function lookupModelMetadata(modelName: string): Promise<ModelMetadata | null> {
  const payload = await fetchModelsPayload();
  const target = normalize(modelName);

  const exactMatches: Array<{ provider: string; modelId: string; model: any }> = [];
  const fuzzyMatches: Array<{ provider: string; modelId: string; model: any }> = [];

  for (const [provider, providerData] of Object.entries(payload)) {
    const models = providerData?.models;
    if (!models || typeof models !== 'object') continue;

    for (const [modelId, model] of Object.entries(models)) {
      const candidates = [modelId, model?.id, model?.name].filter(Boolean).map((v) => normalize(String(v)));

      if (candidates.includes(target)) {
        exactMatches.push({ provider, modelId, model });
        continue;
      }

      if (candidates.some((candidate) => candidate.includes(target) || target.includes(candidate))) {
        fuzzyMatches.push({ provider, modelId, model });
      }
    }
  }

  const match = exactMatches[0] ?? fuzzyMatches[0];
  if (!match) return null;
  return toMetadata(match.provider, match.modelId, match.model);
}
