import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';

import type { ModelMetadata } from '../config/app-config.js';

export type SetupStep = 'baseUrl' | 'apiKey' | 'model' | 'confirm';

export type SetupDraft = {
  baseUrl: string;
  apiKey: string;
  model: string;
  modelMetadata: ModelMetadata | null;
};

type SetupScreenProps = {
  step: SetupStep;
  input: string;
  draft: SetupDraft;
  busy: boolean;
  error: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
};

function stepTitle(step: SetupStep): string {
  switch (step) {
    case 'baseUrl':
      return 'Step 1 · Base URL';
    case 'apiKey':
      return 'Step 2 · API Key';
    case 'model':
      return 'Step 3 · Model';
    case 'confirm':
      return 'Step 4 · Confirm';
  }
}

function stepHint(step: SetupStep, draft: SetupDraft): string {
  switch (step) {
    case 'baseUrl':
      return 'Examples: https://api.anthropic.com, https://openrouter.ai/api/anthropic, https://cc.whshang.me/v1';
    case 'apiKey':
      return 'Paste the API key. It will be stored locally in ~/.wechat-toolkit/ops-tui/config.json';
    case 'model':
      return 'Enter the model name. The app will query models.dev to fill context window information when possible.';
    case 'confirm':
      return 'Enter `save` to persist the config, or `back` to edit the model name.';
  }
}

export function SetupScreen(props: SetupScreenProps) {
  const metadata = props.draft.modelMetadata;

  return (
    <Box flexDirection="column" gap={1}>
      <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="magenta">Setup</Text>
        <Text color="gray">Configure the local LLM backend before using agent mode.</Text>
      </Box>

      <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} paddingY={0}>
        <Text color="cyan">{stepTitle(props.step)}</Text>
        <Text>{stepHint(props.step, props.draft)}</Text>
        <Text color="gray">Compatibility: anthropic-compatible</Text>
        <Text color="gray">Base URL: {props.draft.baseUrl || '(unset)'}</Text>
        <Text color="gray">API key: {props.draft.apiKey ? 'configured' : '(unset)'}</Text>
        <Text color="gray">Model: {props.draft.model || '(unset)'}</Text>
      </Box>

      {metadata && (
        <Box borderStyle="round" borderColor="blue" flexDirection="column" paddingX={1} paddingY={0}>
          <Text color="blue">Model metadata</Text>
          <Text>Provider: {metadata.provider || '(unknown)'}</Text>
          <Text>Model: {metadata.displayName || metadata.modelId || '(unknown)'}</Text>
          <Text>Context: {metadata.contextWindow ?? '(unknown)'}</Text>
          <Text>Output: {metadata.maxOutputTokens ?? '(unknown)'}</Text>
        </Box>
      )}

      {props.error ? <Text color="red">{props.error}</Text> : null}

      <Box borderStyle="round" borderColor={props.busy ? 'yellow' : 'green'} paddingX={1} paddingY={0}>
        {props.busy ? (
          <Box gap={1}>
            <Text color="yellow"><Spinner type="dots" /></Text>
            <Text color="yellow">Resolving model metadata...</Text>
          </Box>
        ) : (
          <TextInput value={props.input} onChange={props.onChange} onSubmit={props.onSubmit} placeholder="Type and press Enter..." />
        )}
      </Box>

      <Text color="gray">Setup flow: base URL → API key → model → save</Text>
    </Box>
  );
}
