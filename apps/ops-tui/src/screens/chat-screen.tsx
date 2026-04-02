import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';

import type { OpsTuiConfig } from '../config/app-config.js';
import { maskSecret } from '../config/app-config.js';

export type ChatMessage = {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** Optional unique identifier for React key stabilization; falls back to index-based key when absent. */
  id?: string;
  /** Flag indicating this message is the active streaming placeholder. */
  isStreaming?: boolean;
};

type ChatScreenProps = {
  messages: ChatMessage[];
  input: string;
  busy: boolean;
  status: string;
  config: OpsTuiConfig | null;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
};

const roleColor: Record<ChatMessage['role'], string> = {
  user: 'cyan',
  assistant: 'green',
  system: 'yellow',
};

/**
 * Truncate overly long messages for display in the TUI.
 * Shows the full message for the last 3 messages, truncates older ones.
 */
function renderMessageContent(message: ChatMessage, shouldTruncate: boolean): string {
  if (!shouldTruncate) return message.content;
  // Show first 300 chars + indicator for older messages
  if (message.content.length > 300) {
    return message.content.slice(0, 300) + '\n... (truncated)';
  }
  return message.content;
}

export function ChatScreen(props: ChatScreenProps) {
  const isConfigured = props.config !== null;
  const modelName = props.config?.model ?? '—';
  const endpoint = props.config?.baseUrl ?? '—';
  const maskedKey = props.config ? maskSecret(props.config.apiKey) : '—';
  const compat = props.config?.apiCompatibility ?? '—';
  const contextWindow = props.config?.modelMetadata?.contextWindow;
  const maxOutput = props.config?.modelMetadata?.maxOutputTokens;

  // Find the most recent streaming message
  const streamingMsg = [...props.messages].reverse().find((m) => m.isStreaming) ?? undefined;
  // Find messages that are not streaming
  const stableMessages = props.messages.filter((m) => !m.isStreaming);

  return (
    <Box flexDirection="column" gap={1}>
      {/* Config Summary Banner */}
      <Box borderStyle="round" borderColor={isConfigured ? 'green' : 'red'} paddingX={1} paddingY={0}>
        <Box flexDirection="column" gap={0}>
          <Box>
            <Text color={isConfigured ? 'green' : 'red'} bold>
              {isConfigured ? '✓' : '✗'} Config summary:
            </Text>
            <Text color={isConfigured ? 'green' : 'red'} bold>
              {' '}{isConfigured ? 'Backend configured' : 'Not configured'}
            </Text>
          </Box>
          <Box>
            <Text color="gray">  Model:         </Text>
            <Text>{modelName}</Text>
          </Box>
          <Box>
            <Text color="gray">  Endpoint:      </Text>
            <Text>{endpoint}</Text>
          </Box>
          <Box>
            <Text color="gray">  API Key:       </Text>
            <Text>{maskedKey}</Text>
          </Box>
          <Box>
            <Text color="gray">  Compatibility: </Text>
            <Text>{compat}</Text>
          </Box>
          {isConfigured && (
            <>
              <Box>
                <Text color="gray">  Context:       </Text>
                <Text>{typeof contextWindow === 'number' ? `${contextWindow.toLocaleString()} tokens` : '(unknown)'}</Text>
              </Box>
              <Box>
                <Text color="gray">  Max output:    </Text>
                <Text>{typeof maxOutput === 'number' ? `${maxOutput.toLocaleString()} tokens` : '(unknown)'}</Text>
              </Box>
            </>
          )}
        </Box>
      </Box>

      {/* Header */}
      <Box borderStyle="round" borderColor="cyan" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="cyan" bold>Chat</Text>
          <Text color="gray">
            Ask about group chats, private chats, moments, follow-ups, and operational risks.
          </Text>
      </Box>

      {/* Messages Area */}
      <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} paddingY={0} minHeight={18}>
        {stableMessages.length === 0 && !streamingMsg ? (
          <Text color="gray">No messages yet. Try: summarize the AI group today.</Text>
        ) : (
          <>
            {/* Stable messages - show last 10 */}
            {stableMessages.slice(-10).map((message, index) => {
              const isRecent = index >= stableMessages.length - 3;
              return (
                <Box key={message.id ?? `${message.role}-${index}`} flexDirection="column" marginBottom={1}>
                  <Text color={roleColor[message.role]} bold>
                    {message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Copilot' : 'System'}
                  </Text>
                  <Text wrap="wrap">{renderMessageContent(message, !isRecent)}</Text>
                </Box>
              );
            })}
            {/* Streaming message - shown at the bottom while streaming */}
            {streamingMsg && (
              <Box flexDirection="column" marginBottom={1}>
                <Text color="green" bold>Copilot<Text color="green"> (streaming...)</Text></Text>
                <Text wrap="wrap">{renderMessageContent(streamingMsg, false)}</Text>
              </Box>
            )}
          </>
        )}
      </Box>

      {/* Input Area */}
      <Box borderStyle="round" borderColor={props.busy ? 'yellow' : 'green'} paddingX={1} paddingY={0}>
        {props.busy ? (
          <Box gap={1}>
            <Text color="yellow">
              <Spinner type="dots" />
            </Text>
            <Text color="yellow">{props.status || 'Running agent...'}</Text>
          </Box>
        ) : (
          <TextInput
            value={props.input}
            onChange={props.onChange}
            onSubmit={props.onSubmit}
            placeholder="Ask WeChat Ops Copilot..."
          />
        )}
      </Box>

      <Text color="gray">Hotkeys: 1 chat · 2 inbox · 3 monitor · 4 reply queue · q quit</Text>
    </Box>
  );
}
