import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';

import { createWechatOpsAgent } from './agent/create-agent.js';
import { configPath, maskSecret, type ApiTestResult, type OpsTuiConfig, loadAppConfig, saveAppConfig, testApiConnection } from './config/app-config.js';
import { lookupModelMetadata } from './config/models-dev.js';
import { executeLocalCommand } from './lib/local-commands.js';
import { ChatScreen, type ChatMessage } from './screens/chat-screen.js';
import { InboxScreen } from './screens/inbox-screen.js';
import { MonitorScreen } from './screens/monitor-screen.js';
import { ReplyQueueScreen } from './screens/reply-queue-screen.js';
import { SetupScreen, type ConfirmAction, type SetupDraft, type SetupStep } from './screens/setup-screen.js';
import { clearSession, loadSession, saveSession, getActiveSessionId, resetSessionId } from './storage/session.js';
import { countUnresolvedAlerts, countAlertsBySeverity } from './storage/alerts.js';
import { saveMessages as saveMessagesDb, loadMessages as loadMessagesDb } from './storage/messages.js';

type TabKey = 'chat' | 'inbox' | 'monitor' | 'reply-queue';
const tabOrder: TabKey[] = ['chat', 'inbox', 'monitor', 'reply-queue'];

// --- Submit guard & message deduplication helpers ---

/**
 * Deduplicate messages: when duplicate assistant or system messages share the same
 * role+content within the last few entries, keep only the last occurrence.
 * Prevents double-submit artefacts from leaking into the conversation thread.
 */
function deduplicateMessages(messages: ChatMessage[]): ChatMessage[] {
  if (messages.length <= 1) return messages;

  const result: ChatMessage[] = [];
  const seen = new Map<string, number>(); // content-hash -> last index in result

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const key = `${msg.role}:${msg.content}`;
    const prevIndex = seen.get(key);

    // Only dedupe non-user messages that are adjacent or near-adjacent (last 3)
    const isRecentDuplicate = prevIndex !== undefined && i - prevIndex <= 3;
    if (msg.role !== 'user' && isRecentDuplicate) {
      // Replace previous occurrence with this one (keeps latest)
      if (prevIndex !== undefined) {
        result.splice(prevIndex, 1);
        // Rebuild seen map for remaining items
        seen.clear();
        result.forEach((m, idx) => {
          seen.set(`${m.role}:${m.content}`, idx);
        });
      }
    } else {
      seen.set(key, result.length);
      result.push(msg);
    }
  }

  return result;
}

/** Categorise common agent / API errors into actionable messages. */
function formatAgentError(raw: unknown): string {
  const message = raw instanceof Error ? raw.message : String(raw);
  const lower = message.toLowerCase();

  // --- Authentication errors ---
  if (
    lower.includes('authentication') ||
    lower.includes('auth_error') ||
    lower.includes('api_key') ||
    lower.includes('apikey') ||
    lower.includes('unauthorized') ||
    /\b401\b/.test(lower) ||
    lower.includes('invalid api key') ||
    lower.includes('invalid_api_key')
  ) {
    return [
      'Authentication failed — your API key was rejected.',
      '',
      'Fix: Run /setup to re-enter a valid API key, or run /config to review the current key.',
    ].join('\n');
  }

  // --- Model not found ---
  if (
    lower.includes('model_not_found') ||
    lower.includes('model not found') ||
    lower.includes('invalid model') ||
    lower.includes('unsupported model') ||
    /\b404\b/.test(lower)
  ) {
    return [
      `Model not found: the configured model was rejected by the server.`,
      '',
      'Fix: Run /setup and choose a valid model name, or run /config to see the current model.',
    ].join('\n');
  }

  // --- Base URL / network errors ---
  if (
    lower.includes('fetch') ||
    lower.includes('network') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('timeout') ||
    lower.includes('eai_again')
  ) {
    return [
      'Cannot reach the API server — check the base URL and network connection.',
      '',
      'Fix: Run /config to verify the base URL is correct, or run /setup to reconfigure.',
    ].join('\n');
  }

  // --- Rate limits ---
  if (
    lower.includes('rate_limit') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    /\b429\b/.test(lower)
  ) {
    return [
      'Rate limited — too many requests. Please wait a moment and try again.',
    ].join('\n');
  }

  // --- Context window exceeded ---
  if (
    lower.includes('context_length') ||
    lower.includes('context window') ||
    lower.includes('too many tokens')
  ) {
    return [
      'Context window exceeded — the conversation is too long for this model.',
      '',
      'Fix: Run /clear to start a new conversation, or use /setup to select a model with a larger context window.',
    ].join('\n');
  }

  // --- Fallback ---
  return `Agent error: ${message}\n\nIf this persists, run /config to review your settings or /setup to reconfigure.`;
}

function createInitialDraft(): SetupDraft {
  return {
    baseUrl: '',
    apiKey: '',
    model: '',
    modelMetadata: null,
  };
}

function buildSetupFingerprint(draft: SetupDraft): string {
  return JSON.stringify({
    baseUrl: draft.baseUrl.trim(),
    apiKey: draft.apiKey,
    model: draft.model.trim(),
  });
}

function formatSavedConfigSummary(config: OpsTuiConfig): string {
  const meta = config.modelMetadata ?? {};
  const lines = [
    'Saved config summary',
    '',
    `- Mode: ${config.apiCompatibility}`,
    `- Base URL: ${config.baseUrl}`,
    `- API key: ${maskSecret(config.apiKey)}`,
    `- Model: ${config.model}`,
    `- Provider: ${meta.provider || '(unknown)'}`,
    `- Context window: ${typeof meta.contextWindow === 'number' ? meta.contextWindow.toLocaleString() : '(unknown)'}`,
    `- Max output: ${typeof meta.maxOutputTokens === 'number' ? meta.maxOutputTokens.toLocaleString() : '(unknown)'}`,
    `- Config file: ${configPath}`,
    `- Updated at: ${config.updatedAt}`,
    '',
    'Agent mode is enabled. Slash commands still work via /help.',
  ];

  return lines.join('\n');
}

export function App() {
  const { exit } = useApp();
  const agentRef = useRef<ReturnType<typeof createWechatOpsAgent> | null>(null);

  // Ref-based submit guard — synchronously prevents double-submits even when React
  // state has not yet propagated (the classic Enter-key race window).
  const isSubmittingRef = useRef(false);

  const [activeTab, setActiveTab] = useState<TabKey>('chat');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('Booting...');
  const [config, setConfig] = useState<OpsTuiConfig | null>(null);
  const [setupMode, setSetupMode] = useState(true);
  const [setupStep, setSetupStep] = useState<SetupStep>('baseUrl');
  const [setupDraft, setSetupDraft] = useState<SetupDraft>(createInitialDraft());
  const [setupError, setSetupError] = useState('');
  const [setupTestResult, setSetupTestResult] = useState<ApiTestResult | null>(null);
  const [setupTesting, setSetupTesting] = useState(false);
  const [setupLastTestFingerprint, setSetupLastTestFingerprint] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [restorePrompt, setRestorePrompt] = useState(false);
  const [pendingSession, setPendingSession] = useState<ChatMessage[] | null>(null);
  const [alertCount, setAlertCount] = useState(0);
  const [alertBadge, setAlertBadge] = useState<{critical: number; high: number; medium: number; low: number}>({ critical: 0, high: 0, medium: 0, low: 0 });

  /** Convert SDK internal messages to ChatMessage format for display. */
  function sdkMessagesToDisplayMessages(sdkMessages: any[]): ChatMessage[] {
    const result: ChatMessage[] = [];
    for (const msg of sdkMessages) {
      // Assistant message — extract text content
      if (msg.type === 'assistant') {
        let text = '';
        if (msg.message && msg.message.content) {
          const content = Array.isArray(msg.message.content)
            ? msg.message.content as any[]
            : [msg.message.content];
          for (const block of content) {
            if (typeof block === 'string') text += block;
            else if (block?.type === 'text') text += block.text || '';
          }
        }
        if (text.trim()) {
          result.push({
            role: 'assistant',
            content: text.trim(),
            id: msg.uuid ?? undefined,
          });
        }
      }
      // User message
      else if (msg.type === 'user') {
        let content = '';
        if (msg.message?.content) {
          if (Array.isArray(msg.message.content)) {
            for (const block of msg.message.content) {
              if (block?.type === 'text') content += block.text || '';
              else if (typeof block === 'string') content += block;
            }
          } else if (typeof msg.message.content === 'string') {
            content = msg.message.content;
          }
        }
        if (content.trim()) {
          result.push({ role: 'user', content: content.trim(), id: msg.uuid ?? undefined });
        }
      }
      // System message (informational)
      else if (msg.type === 'system' && msg.subtype === 'informational') {
        result.push({
          role: 'system',
          content: msg.content || '',
          id: msg.uuid ?? undefined,
        });
      }
    }
    return result;
  }

  /** Restore messages from the agent's conversation history. */
  function restoreAgentMessages(): ChatMessage[] {
    if (!agentRef.current) return [];
    try {
      const agentMessages = agentRef.current.getMessages();
      return sdkMessagesToDisplayMessages(agentMessages as any[]);
    } catch {
      return [];
    }
  }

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
          // Try to restore from SQLite for continuity with the agent
          try {
            const sessionId = getActiveSessionId();
            const dbMessages = loadMessagesDb(sessionId);
            if (dbMessages.length > 0) {
              // Restore display messages from SQLite if they differ from JSON cache
              setMessages([...dbMessages]);
            }
          } catch {
            // Ignore SQLite errors — rely on JSON session
          }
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
        // Check for existing SQLite messages from previous session
        try {
          const sessionId = getActiveSessionId();
          const existing = loadMessagesDb(sessionId);
          if (existing.length > 0) {
            setPendingSession(existing);
            setRestorePrompt(true);
            setMessages([
              {
                role: 'system',
                content: `Previous session found (${existing.length} messages in local database). Type "restore" to resume, or "new" to start fresh.`,
              },
            ]);
            setStatus('Previous session available');
            return;
          }
        } catch {
          // Ignore SQLite errors
        }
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

  // Poll alert counts periodically for the tab bar badge
  useEffect(() => {
    function refresh() {
      try {
        const total = countUnresolvedAlerts();
        const bySev = countAlertsBySeverity();
        setAlertCount(total);
        setAlertBadge({
          critical: bySev.critical ?? 0,
          high: bySev.high ?? 0,
          medium: bySev.medium ?? 0,
          low: bySev.low ?? 0,
        });
      } catch {
        // Silently ignore — metadata.db may not exist or schema may lag
      }
    }
    refresh();
    const timer = setInterval(refresh, 30000); // refresh every 30s
    return () => clearInterval(timer);
  }, []);

  // Persist messages to both SQLite and JSON on change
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

  const setupFingerprint = useMemo(() => buildSetupFingerprint(setupDraft), [setupDraft]);
  const setupNeedsRetest = setupLastTestFingerprint !== setupFingerprint;

  async function runSetupConnectionTest(): Promise<ApiTestResult> {
    setSetupTesting(true);
    setSetupError('');
    setStatus('Testing API connection...');
    try {
      const result = await testApiConnection(
        setupDraft.baseUrl,
        setupDraft.apiKey,
        setupDraft.model,
      );
      setSetupTestResult(result);
      setSetupLastTestFingerprint(setupFingerprint);
      setStatus(result.ok ? 'Connection test passed' : 'Connection test failed');
      return result;
    } catch (error) {
      const failedResult: ApiTestResult = {
        ok: false,
        status: null,
        message: `Connection test crashed.\nDetails: ${error instanceof Error ? error.message : String(error)}\nAction: Verify the backend URL and retry.`,
      };
      setSetupTestResult(failedResult);
      setSetupLastTestFingerprint(setupFingerprint);
      setStatus('Connection test error');
      return failedResult;
    } finally {
      setSetupTesting(false);
    }
  }

  async function handleSetupSubmit(value: string) {
    const prompt = value.trim();
    if (!prompt || busy) return;

    setInput('');
    setSetupError('');

    if (setupStep === 'baseUrl') {
      setSetupDraft((prev) => ({ ...prev, baseUrl: prompt }));
      setSetupTestResult(null);
      setSetupLastTestFingerprint(null);
      setSetupStep('apiKey');
      return;
    }

    if (setupStep === 'apiKey') {
      setSetupDraft((prev) => ({ ...prev, apiKey: prompt }));
      setSetupTestResult(null);
      setSetupLastTestFingerprint(null);
      setSetupStep('model');
      return;
    }

    if (setupStep === 'model') {
      setBusy(true);
      setStatus('Loading model metadata...');
      try {
        const metadata = await lookupModelMetadata(prompt);
        setSetupTestResult(null);
        setSetupLastTestFingerprint(null);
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
  }

  async function handleSetupAction(action: ConfirmAction) {
    setSetupError('');

    if (action === 'back') {
      setSetupStep('model');
      return;
    }

    if (action === 'test') {
      await runSetupConnectionTest();
      return;
    }

    if (action === 'save') {
      setBusy(true);
      try {
        let result = setupTestResult;
        if (!result || setupNeedsRetest) {
          setStatus('Auto-testing config before save...');
          result = await runSetupConnectionTest();
        }

        if (!result.ok) {
          setSetupError(`Cannot save this config yet.\n\n${result.message}`);
          setStatus('Fix setup before saving');
          return;
        }

        setStatus('Saving config...');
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
            content: formatSavedConfigSummary(saved),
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
    // Synchronous ref-guard — prevents double-submit even before React state propagates.
    if (!prompt || busy || isSubmittingRef.current) return;

    // Activate the guard immediately (before any async work or state updates).
    isSubmittingRef.current = true;
    setInput('');

    // Handle restore prompt
    if (restorePrompt && pendingSession) {
      const normalized = prompt.toLowerCase();
      if (normalized === 'restore' || normalized === 'r') {
        setMessages([...pendingSession]);
        setRestorePrompt(false);
        setPendingSession(null);
        setStatus('Session restored');
        isSubmittingRef.current = false;
        return;
      }
      // "new" or anything else — start fresh
      setRestorePrompt(false);
      setPendingSession(null);
      await clearSession();
      // Start a new session ID
      resetSessionId();
      if (!config) {
        setSetupMode(true);
        setSetupStep('baseUrl');
        setSetupDraft(createInitialDraft());
        setSetupError('');
        setMessages([{ role: 'system', content: 'Starting fresh. Complete setup to begin.' }]);
        setStatus('Setup required');
      } else {
        // Re-create the agent to clear its internal history
        agentRef.current = createWechatOpsAgent(config);
        setMessages([
          {
            role: 'system',
            content: `Session cleared. Loaded config for ${config.model}. Type /help for commands.`,
          },
        ]);
        setStatus('Anthropic agent ready');
      }
      isSubmittingRef.current = false;
      return;
    }

    // /clear command
    if (prompt === '/clear') {
      setMessages([{ role: 'system', content: 'Chat cleared. Session history wiped.' }]);
      await clearSession();
      // Reset agent history
      if (agentRef.current) {
        agentRef.current.clear();
      }
      setStatus('Chat cleared');
      isSubmittingRef.current = false;
      return;
    }

    setBusy(true);
    setMessages((prev) => [...prev, { role: 'user', content: prompt }]);

    // Add streaming placeholder for assistant response
    const streamingId = `stream-${Date.now()}`;
    const streamingMsg: ChatMessage = {
      role: 'assistant',
      content: '',
      id: streamingId,
      isStreaming: true,
    };

    try {
      if (prompt.startsWith('/') || !config || !agentRef.current) {
        const fallback = await executeLocalCommand(prompt, config);
        setMessages((prev) => deduplicateMessages([...prev, { role: 'assistant', content: fallback.text }]));
        setStatus(fallback.status || 'Fallback');
        if (fallback.reopenSetup) {
          setSetupMode(true);
          setSetupStep('baseUrl');
          setSetupDraft(createInitialDraft());
          setSetupError('');
          setSetupTestResult(null);
          setSetupTesting(false);
        }
        return;
      }

      // Add streaming placeholder to display
      setMessages((prev) => [...prev, streamingMsg]);

      setStatus('Querying local WeChat tools...');

      // Use streaming query for real-time output
      let fullText = '';
      let numTurns = 0;
      const startTime = Date.now();

      for await (const event of agentRef.current.query(prompt)) {
        if (event.type === 'assistant') {
          // Extract text from assistant message
          let textBlock = '';
          const content = event.message?.content;
          if (typeof content === 'string') {
            textBlock = content;
          } else if (Array.isArray(content)) {
            for (const block of content) {
              if (typeof block === 'string') textBlock += block;
              else if (block?.type === 'text') textBlock += block.text || '';
            }
          }

          if (textBlock) {
            fullText = textBlock.trim();
            // Update streaming message with accumulated content
            setMessages((prev) => {
              const updated = prev.map((m) =>
                m.id === streamingId ? { ...m, content: fullText } : m
              );
              return deduplicateMessages(updated);
            });
          }
        } else if (event.type === 'user') {
          numTurns++;
        }

        // Periodically persist to SQLite (every ~2 turns or substantial change)
        if (fullText.length > 0 && numTurns % 2 === 0) {
          const sessionId = getActiveSessionId();
          try {
            const currentMessages = [
              { role: 'user' as const, content: prompt },
              { role: 'assistant' as const, content: fullText },
            ];
            saveMessagesDb(sessionId, [...loadMessagesDb(sessionId), ...currentMessages]);
          } catch {
            // Ignore SQLite errors during streaming
          }
        }
      }

      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: fullText.trim() || '(empty response)',
        id: undefined, // Use standard message id after streaming completes
      };

      setMessages((prev) => deduplicateMessages([...prev, assistantMsg]));
      const duration = ((Date.now() - startTime) / 1000).toFixed(1);
      setStatus(`Done in ${duration}s · ${numTurns} turns`);
    } catch (error) {
      // Remove streaming placeholder on error
      setMessages((prev) => prev.filter((m) => !m.isStreaming));
      const formattedMessage = formatAgentError(error);
      setMessages((prev) => deduplicateMessages([...prev, { role: 'system', content: formattedMessage }]));
      const errorRaw = error instanceof Error ? error.message : String(error);
      setStatus(`Failed: ${errorRaw.slice(0, 60)}`);
    } finally {
      setBusy(false);
      isSubmittingRef.current = false;
    }
  }

  const nav = useMemo(
    () => tabOrder.map((tab, index) => ({ key: tab, label: `${index + 1} ${tab}`, active: tab === activeTab })),
    [activeTab],
  );

  function renderInboxNavLabel(): string {
    if (alertCount === 0) return '2 inbox';
    // Build a compact badge like "2 inbox [3!]" where ! indicates critical
    const parts = ['2 inbox'];
    const badges: string[] = [];
    if (alertBadge.critical > 0) badges.push(`${alertBadge.critical}!`);
    if (alertBadge.high > 0) badges.push(`${alertBadge.high}`);
    if (badges.length === 0 && alertCount > 0) badges.push(`${alertCount}`);
    if (badges.length > 0) parts.push(`[${badges.join(',')}]`);
    return parts.join(' ');
  }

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
            testResult={setupTestResult}
            testing={setupTesting}
            saveRequiresTest={setupNeedsRetest || !setupTestResult}
            onChange={setInput}
            onSubmit={(value) => void handleSetupSubmit(value)}
            onAction={(action) => void handleSetupAction(action)}
          />
        </Box>
      ) : (
        <>
          <Box marginTop={1} gap={2}>
            {tabOrder.map((tab, idx) => {
              const isActive = tab === activeTab;
              const label = tab === 'inbox' ? renderInboxNavLabel() : `${idx + 1} ${tab}`;
              const color = isActive ? 'cyan' : (tab === 'inbox' && alertCount > 0 ? 'yellow' : 'gray');
              return (
                <Text key={tab} color={color}>
                  {isActive ? `[${label}]` : label}
                </Text>
              );
            })}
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
