import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';
import SelectInput from 'ink-select-input';

import { configPath, maskSecret, type ApiTestResult, type ModelMetadata } from '../config/app-config.js';

export type SetupStep = 'baseUrl' | 'apiKey' | 'model' | 'confirm';

export type SetupDraft = {
  baseUrl: string;
  apiKey: string;
  model: string;
  modelMetadata: ModelMetadata | null;
};

export type ConfirmAction = 'test' | 'save' | 'back';

type SetupScreenProps = {
  step: SetupStep;
  input: string;
  draft: SetupDraft;
  busy: boolean;
  error: string;
  testResult: ApiTestResult | null;
  testing: boolean;
  saveRequiresTest: boolean;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  onAction: (action: ConfirmAction) => void;
};

function renderTestStatusLabel(testResult: ApiTestResult | null, saveRequiresTest: boolean): {text: string; color: string} {
  if (!testResult) {
    return saveRequiresTest
      ? { text: 'Not tested yet — Save will run a connection test first.', color: 'yellow' }
      : { text: 'Not tested yet.', color: 'yellow' };
  }

  if (saveRequiresTest) {
    return { text: 'Config changed after the last test — Save will re-test automatically.', color: 'yellow' };
  }

  if (testResult.ok) {
    return { text: 'Latest connection test passed.', color: 'green' };
  }

  return { text: 'Latest connection test failed — fix the issue before saving.', color: 'red' };
}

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
  const isConfirm = props.step === 'confirm';
  const testStatus = renderTestStatusLabel(props.testResult, props.saveRequiresTest);

  const confirmItems = [
    { label: '🔍  Test Connection  — verify API key works before saving', value: 'test' as const },
    { label: '💾  Save & Continue  — auto-test first if needed', value: 'save' as const },
    { label: '← Back to edit model', value: 'back' as const },
  ];

  // Update hint for confirm step since it no longer needs text input
  function stepHintUpdated(step: SetupStep, draft: SetupDraft): string {
    if (step === 'confirm') {
      return 'Review the config below. Test Connection is explicit, and Save will automatically run the test first if you have not already passed one for the current values.';
    }
    return stepHint(step, draft);
  }

  return (
    <Box flexDirection="column" gap={1}>
      <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="magenta">Setup</Text>
        <Text color="gray">Configure the local LLM backend before using agent mode.</Text>
      </Box>

      <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} paddingY={0}>
        <Text color="cyan">{stepTitle(props.step)}</Text>
        <Text>{stepHintUpdated(props.step, props.draft)}</Text>
        <Text color="gray">Compatibility: anthropic-compatible</Text>
        <Text color="gray">Base URL: {props.draft.baseUrl || '(unset)'}</Text>
        <Text color="gray">API key: {props.draft.apiKey ? maskSecret(props.draft.apiKey) : '(unset)'}</Text>
        <Text color="gray">Model: {props.draft.model || '(unset)'}</Text>
        <Text color={testStatus.color}>Connection test: {testStatus.text}</Text>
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

      {props.testResult && (
        <Box
          borderStyle="round"
          borderColor={props.testResult.ok ? 'green' : 'red'}
          flexDirection="column"
          paddingX={1}
          paddingY={0}
        >
          <Text color={props.testResult.ok ? 'green' : 'red'} bold>
            {props.testResult.ok ? '✓ Connection Test Passed' : '✗ Connection Test Failed'}
          </Text>
          {props.testResult.status != null && (
            <Text color="gray">Status: {props.testResult.status}</Text>
          )}
          {props.testResult.endpointType && (
            <Text color="gray">Endpoint type: {props.testResult.endpointType}</Text>
          )}
          {props.testResult.attemptedUrl && (
            <Text color="gray">Test URL: {props.testResult.attemptedUrl}</Text>
          )}
          <Text>{props.testResult.message}</Text>
        </Box>
      )}

      {props.testing && (
        <Box
          borderStyle="round"
          borderColor="yellow"
          flexDirection="column"
          paddingX={1}
          paddingY={0}
        >
          <Box gap={1}>
            <Text color="yellow"><Spinner type="dots" /></Text>
            <Text color="yellow">Testing API connection...</Text>
          </Box>
        </Box>
      )}

      {props.error && !props.testing ? <Text color="red">{props.error}</Text> : null}

      <Box
        borderStyle="round"
        borderColor={props.busy || props.testing ? 'yellow' : 'green'}
        paddingX={1}
        paddingY={0}
      >
        {props.busy ? (
          <Box gap={1}>
            <Text color="yellow"><Spinner type="dots" /></Text>
            <Text color="yellow">Resolving model metadata...</Text>
          </Box>
        ) : isConfirm ? (
          <SelectInput<ConfirmAction>
            items={confirmItems}
            initialIndex={0}
            onSelect={(item) => props.onAction(item.value)}
          />
        ) : (
          <TextInput
            value={props.input}
            onChange={props.onChange}
            onSubmit={props.onSubmit}
            placeholder="Type and press Enter..."
          />
        )}
      </Box>

      <Box flexDirection="column">
        <Text color="gray">Setup flow: base URL → API key → model → review → test/save</Text>
        <Text color="gray">Saved config path: {configPath}</Text>
      </Box>
    </Box>
  );
}
