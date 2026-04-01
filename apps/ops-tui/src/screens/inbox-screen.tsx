import React from 'react';
import { Box, Text } from 'ink';

export function InboxScreen() {
  return (
    <Box flexDirection="column" gap={1}>
      <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="magenta">Inbox</Text>
        <Text color="gray">Actionable alerts, leads, unanswered threads, and operator tasks will land here.</Text>
      </Box>
      <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column">
        <Text>- v1 target: aggregate high-intent leads and risk signals</Text>
        <Text>- source: groups, private chats, moments</Text>
        <Text>- next: wire monitor runtime and local state store</Text>
      </Box>
    </Box>
  );
}
