import test from 'node:test';
import assert from 'node:assert/strict';

import { executeLocalCommand, shouldUseSlashFallback } from '../lib/local-commands.js';
import type { OpsTuiConfig } from '../config/app-config.js';

const anthropicConfig: OpsTuiConfig = {
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'sk-test-1234567890',
  model: 'claude-test',
  apiCompatibility: 'anthropic-compatible',
  createdAt: '2026-04-02T00:00:00.000Z',
  updatedAt: '2026-04-02T00:00:00.000Z',
  modelMetadata: {
    provider: 'anthropic',
    contextWindow: 200000,
    maxOutputTokens: 8192,
  },
};

test('slash fallback remains available while agent mode exists', async (t) => {
  await t.test('slash commands still force fallback even when agent mode is available', async () => {
    assert.equal(shouldUseSlashFallback('/help', anthropicConfig, true), true);

    const result = await executeLocalCommand('/help', anthropicConfig);
    assert.equal(result.status, 'Help');
    assert.match(result.text, /WeChat Ops Copilot slash commands/);
    assert.match(result.text, /Current model: claude-test/);
  });

  await t.test('natural language uses fallback when config is missing', async () => {
    assert.equal(shouldUseSlashFallback('show me latest alerts', null, false), true);

    const result = await executeLocalCommand('show me latest alerts', null);
    assert.equal(result.status, 'Fallback');
    assert.match(result.text, /slash-command fallback/i);
  });

  await t.test('natural language uses fallback when agent is unavailable despite anthropic config', async () => {
    assert.equal(shouldUseSlashFallback('summarize today', anthropicConfig, false), true);

    const result = await executeLocalCommand('summarize today', anthropicConfig);
    assert.equal(result.status, 'Fallback');
    assert.match(result.text, /Agent mode is unavailable right now/);
  });

  await t.test('natural language stays on agent path when config and agent are both ready', () => {
    assert.equal(shouldUseSlashFallback('summarize today', anthropicConfig, true), false);
  });
});