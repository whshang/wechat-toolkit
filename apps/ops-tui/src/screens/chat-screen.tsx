import React from 'react';
import { Box, Text } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';

export type ChatMessage = {
  role: 'user' | 'assistant' | 'system';
  content: string;
};

type ChatScreenProps = {
  messages: ChatMessage[];
  input: string;
  busy: boolean;
  status: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
};

const roleColor: Record<ChatMessage['role'], string> = {
  user: 'cyan',
  assistant: 'green',
  system: 'yellow',
};

export function ChatScreen(props: ChatScreenProps) {
  return (
    <Box flexDirection="column" gap={1}>
      <Box borderStyle="round" borderColor="cyan" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="cyan">Chat</Text>
        <Text color="gray">
          Ask about group chats, private chats, moments, follow-ups, and operational risks.
        </Text>
      </Box>

      <Box borderStyle="round" borderColor="gray" flexDirection="column" paddingX={1} paddingY={0} minHeight={18}>
        {props.messages.length === 0 ? (
          <Text color="gray">No messages yet. Try: summarize the AI group today.</Text>
        ) : (
          props.messages.slice(-10).map((message, index) => (
            <Box key={`${message.role}-${index}`} flexDirection="column" marginBottom={1}>
              <Text color={roleColor[message.role]}>
                {message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Copilot' : 'System'}
              </Text>
              <Text wrap="wrap">{message.content}</Text>
            </Box>
          ))
        )}
      </Box>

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
