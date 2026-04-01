import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';

import { createWechatOpsAgent } from './agent/create-agent.js';
import { type OpsTuiConfig, loadAppConfig, saveAppConfig } from './config/app-config.js';
import { lookupModelMetadata } from './config/models-dev.js';
import { executeLocalCommand } from './lib/local-commands.js';
import { ChatScreen, type ChatMessage } from './screens/chat-screen.js';
import { InboxScreen } from './screens/inbox-screen.js';
import { MonitorScreen } from './screens/monitor-screen.js';
import { ReplyQueueScreen } from './screens/reply-queue-screen.js';
import { SetupScreen, type SetupDraft, type SetupStep } from './screens/setup-screen.js';
import { clearSession, loadSession, saveSession } from './storage/session.js';

type TabKey = 'chat' | 'inbox' | 'monitor' | 'reply-queue';
const tabOrder: TabKey[] = ['chat', 'inbox', 'monitor', 'reply-queue'];

function createInitialDraft(): SetupDraft {
  return {
    baseUrl: '',
    apiKey: '',
    model: '',
    modelMetadata: null,
  };
}

export function App() {
  const { exit } = useApp();
  const agentRef = useRef<ReturnType<typeof createWechatOpsAgent> | null>(null);

  const [activeTab, setActiveTab] = useState<TabKey>('chat');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Booting...');
  const [config, setConfig] = useState<OpsTuiConfig | null>(null);
  const [setupMode, setSetupMode] = useState(true);
  const [setupStep, setSetupStep] = useState<SetupStep>('baseUrl');
  const [setupDraft, setSetupDraft] = useState<SetupDraft>(createInitialDraft());
  const [setupError, setSetupError] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [restorePrompt, setRestorePrompt] = useState(false);
  const [pendingSession, setPendingSession] = useState<ChatMessage[] | null>(null);

  useEffect(() => {
    void (async () => {
      const [loaded, session] = await Promise.all([loadAppConfig(), loadSession()]);

      if (session && session.messages.length > 0) {
        setPendingSession(session.messages);
        setRestorePrompt(true);
        setMessages([
          {
            role: 'system',
            content: `Previous session found (${session.messages.length} messages, saved ${session.savedAt}). Type "restore" to resume, or "new" to start fresh.`,
          },
        ]);
        if (loaded) {
          setConfig(loaded);
          agentRef.current = createWechatOpsAgent(loaded);
          setSetupMode(false);
        }
        setStatus(loaded ? 'Restore previous session?' : 'Setup required');
        return;
      }

      setMessages([
        {
          role: 'system',
          content: 'WeChat Ops Copilot is starting. If no config is found, setup will guide you through base URL, key, and model selection.',
        },
      ]);

      if (loaded) {
        setConfig(loaded);
        agentRef.current = createWechatOpsAgent(loaded);
        setSetupMode(false);
        setStatus('Anthropic agent ready');
        setMessages((prev) => [
          ...prev,
          {
            role: 'system',
            content: `Loaded config for ${loaded.model}. Natural-language agent mode is enabled. Slash commands still work via /help.`,
          },
        ]);
      } else {
        setSetupMode(true);
        setStatus('Setup required');
        setMessages((prev) => [
          ...prev,
          {
            role: 'system',
            content: 'No local config found. Complete setup to enable anthropic-compatible agent mode or use slash fallback later.',
          },
        ]);
      }
    })();
  }, []);

  // Auto-save session when messages change (skip initial empty/restore-prompt state)
  useEffect(() => {
    if (messages.length > 0 && !restorePrompt) {
      void saveSession(messages);
    }
  }, [messages, restorePrompt]);

  useInput((inputKey) => {
    if (inputKey === 'q') {
      exit();
      return;
    }
    if (setupMode) return;
    if (inputKey === '1') setActiveTab('chat');
    if (inputKey === '2') setActiveTab('inbox');
    if (inputKey === '3') setActiveTab('monitor');
    if (inputKey === '4') setActiveTab('reply-queue');
  });

  async function handleSetupSubmit(value: string) {
    const prompt = value.trim();
    if (!prompt || busy) return;

    setInput('');
    setSetupError('');

    if (setupStep === 'baseUrl') {
      setSetupDraft((prev) => ({ ...prev, baseUrl: prompt }));
      setSetupStep('apiKey');
      return;
    }

    if (setupStep === 'apiKey') {
      setSetupDraft((prev) => ({ ...prev, apiKey: prompt }));
      setSetupStep('model');
      return;
    }

    if (setupStep === 'model') {
      setBusy(true);
      setStatus('Loading model metadata...');
      try {
        const metadata = await lookupModelMetadata(prompt);
        setSetupDraft((prev) => ({ ...prev, model: prompt, modelMetadata: metadata }));
        setSetupStep('confirm');
        setStatus('Review config');
      } catch (error) {
        setSetupError(error instanceof Error ? error.message : String(error));
        setStatus('Setup failed');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (setupStep === 'confirm') {
      const normalized = prompt.toLowerCase();
      if (normalized === 'back') {
        setSetupStep('model');
        return;
      }
      if (normalized !== 'save') {
        setSetupError('Enter `save` to persist the config, or `back` to edit it.');
        return;
      }

      setBusy(true);
      setStatus('Saving config...');
      try {
        const saved = await saveAppConfig({
          apiCompatibility: 'anthropic-compatible',
          ...setupDraft,
          modelMetadata: setupDraft.modelMetadata ?? undefined,
        });
        setConfig(saved);
        agentRef.current = createWechatOpsAgent(saved);
        setSetupMode(false);
        setStatus('Anthropic agent ready');
        setMessages((prev) => [
          ...prev,
          {
            role: 'system',
            content: `Config saved for ${saved.model}. Agent mode is enabled. Slash commands still work via /help.`,
          },
        ]);
      } catch (error) {
        setSetupError(error instanceof Error ? error.message : String(error));
        setStatus('Save failed');
      } finally {
        setBusy(false);
      }
    }
  }

  async function handleChatSubmit(value: string) {
    const prompt = value.trim();
    if (!prompt || busy) return;

    setInput('');

    // Handle restore prompt
    if (restorePrompt && pendingSession) {
      const normalized = prompt.toLowerCase();
      if (normalized === 'restore' || normalized === 'r') {
        setMessages([...pendingSession]);
        setRestorePrompt(false);
        setPendingSession(null);
        setStatus('Session restored');
        return;
      }
      // "new" or anything else — start fresh
      setRestorePrompt(false);
      setPendingSession(null);
      await clearSession();
      if (!config) {
        setSetupMode(true);
        setSetupStep('baseUrl');
        setSetupDraft(createInitialDraft());
        setSetupError('');
        setMessages([{ role: 'system', content: 'Starting fresh. Complete setup to begin.' }]);
        setStatus('Setup required');
        return;
      }
      setMessages([
        {
          role: 'system',
          content: `Session cleared. Loaded config for ${config.model}. Type /help for commands.`,
        },
      ]);
      setStatus('Anthropic agent ready');
      return;
    }

    // /clear command
    if (prompt === '/clear') {
      setMessages([{ role: 'system', content: 'Chat cleared. Session history wiped.' }]);
      await clearSession();
      setStatus('Chat cleared');
      return;
    }

    setBusy(true);
    setMessages((prev) => [...prev, { role: 'user', content: prompt }]);

    try {
      if (prompt.startsWith('/') || !config || !agentRef.current) {
        const fallback = await executeLocalCommand(prompt, config);
        setMessages((prev) => [...prev, { role: 'assistant', content: fallback.text }]);
        setStatus(fallback.status || 'Fallback');
        if (fallback.reopenSetup) {
          setSetupMode(true);
          setSetupStep('baseUrl');
          setSetupDraft(createInitialDraft());
          setSetupError('');
        }
        return;
      }

      setStatus('Querying local WeChat tools...');
      const result = await agentRef.current.prompt(prompt);
      setMessages((prev) => [...prev, { role: 'assistant', content: result.text.trim() || '(empty response)' }]);
      setStatus(`Done in ${(result.duration_ms / 1000).toFixed(1)}s · ${result.num_turns} turns`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setMessages((prev) => [...prev, { role: 'system', content: `Agent error: ${message}` }]);
      setStatus('Failed');
    } finally {
      setBusy(false);
    }
  }

  const nav = useMemo(
    () => tabOrder.map((tab, index) => ({ key: tab, label: `${index + 1} ${tab}`, active: tab === activeTab })),
    [activeTab],
  );

  return (
    <Box flexDirection="column" padding={1}>
      <Box borderStyle="round" borderColor="blue" paddingX={1} paddingY={0} justifyContent="space-between">
        <Text color="blueBright">WeChat Ops Copilot</Text>
        <Text color="gray">{status || 'Idle'}</Text>
      </Box>

      {setupMode ? (
        <Box marginTop={1} flexDirection="column">
          <SetupScreen
            step={setupStep}
            input={input}
            draft={setupDraft}
            busy={busy}
            error={setupError}
            onChange={setInput}
            onSubmit={(value) => void handleSetupSubmit(value)}
          />
        </Box>
      ) : (
        <>
          <Box marginTop={1} gap={2}>
            {nav.map((item) => (
              <Text key={item.key} color={item.active ? 'cyan' : 'gray'}>
                {item.active ? `[${item.label}]` : item.label}
              </Text>
            ))}
          </Box>

          <Box marginTop={1} flexDirection="column">
            {activeTab === 'chat' && (
              <ChatScreen
                messages={messages}
                input={input}
                busy={busy}
                status={status}
                config={config}
                onChange={setInput}
                onSubmit={(value) => void handleChatSubmit(value)}
              />
            )}
            {activeTab === 'inbox' && <InboxScreen />}
            {activeTab === 'monitor' && <MonitorScreen />}
            {activeTab === 'reply-queue' && <ReplyQueueScreen />}
          </Box>
        </>
      )}
    </Box>
  );
}
