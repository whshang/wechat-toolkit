import React from 'react';
import { Box, Text } from 'ink';

export function MonitorScreen() {
  return (
    <Box flexDirection="column" gap={1}>
      <Box borderStyle="round" borderColor="yellow" paddingX={1} paddingY={0} flexDirection="column">
        <Text color="yellow">Monitor</Text>
        <Text color="gray">Keyword rules, group watchlists, and cooldown status will live here.</Text>
      </Box>
      <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column">
        <Text>- v1 target: polling-based watcher with rule matches</Text>
        <Text>- rules: keyword, sender/group, moments theme</Text>
        <Text>- future: background daemon and macOS notifications</Text>
      </Box>
    </Box>
  );
}
