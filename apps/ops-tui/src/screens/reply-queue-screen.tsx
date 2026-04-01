import React from 'react';
import { Box, Text } from 'ink';

export function ReplyQueueScreen() {
  return (
    <Box flexDirection="column" gap={1}>
      <Box borderStyle="round" borderColor="green" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="green">Reply Queue</Text>
        <Text color="gray">Semi-automatic reply candidates will queue here for review and controlled sending.</Text>
      </Box>
      <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column">
        <Text>- default mode: generate only, do not send</Text>
        <Text>- hard gates: whitelist, rule-trigger, cooldown, audit log</Text>
        <Text>- future: approve / reject / edit / send workflow</Text>
      </Box>
    </Box>
  );
}
