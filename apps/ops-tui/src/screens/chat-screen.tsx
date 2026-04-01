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

export function ChatScreen(props: ChatScreenProps) {
  const isConfigured = props.config !== null;
  const modelName = props.config?.model ?? '—';
  const endpoint = props.config?.baseUrl ?? '—';
  const maskedKey = props.config ? maskSecret(props.config.apiKey) : '—';
  const compat = props.config?.apiCompatibility ?? '—';

  return (
    <Box flexDirection="column" gap={1}>
      {/* Config Status Banner */}
      <Box borderStyle="round" borderColor={isConfigured ? 'green' : 'red'} paddingX={1} paddingY={0}>
        <Box flexDirection="column" gap={0}>
          <Box>
            <Text color={isConfigured ? 'green' : 'red'} bold>
              {isConfigured ? '✓' : '✗'} Config:
            </Text>
            <Text color={isConfigured ? 'green' : 'red'} bold>
              {' '}{isConfigured ? 'Backend configured' : 'Not configured'}
            </Text>
          </Box>
          <Box>
            <Text color="gray">  Model:       </Text>
            <Text>{modelName}</Text>
          </Box>
          <Box>
            <Text color="gray">  Endpoint:    </Text>
            <Text>{endpoint}</Text>
          </Box>
          <Box>
            <Text color="gray">  API Key:     </Text>
            <Text>{maskedKey}</Text>
          </Box>
          <Box>
            <Text color="gray">  Compatibility: </Text>
            <Text>{compat}</Text>
          </Box>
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
        {props.messages.length === 0 ? (
          <Text color="gray">No messages yet. Try: summarize the AI group today.</Text>
        ) : (
          props.messages.slice(-10).map((message, index) => (
            <Box key={message.id ?? `${message.role}-${index}`} flexDirection="column" marginBottom={1}>
              <Text color={roleColor[message.role]} bold>
                {message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Copilot' : 'System'}
              </Text>
              <Text wrap="wrap">{message.content}</Text>
            </Box>
          ))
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
