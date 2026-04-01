import { createAgent, getAllBaseTools } from '@shipany/open-agent-sdk';

import type { OpsTuiConfig } from '../config/app-config.js';

import { repoRoot } from '../lib/paths.js';

export function createWechatOpsAgent(config: OpsTuiConfig) {
  return createAgent({
    cwd: repoRoot,
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    model: config.model,
    permissionMode: 'bypassPermissions',
    tools: getAllBaseTools(),
    allowedTools: ['Bash', 'Read', 'Glob', 'Grep'],
    systemPrompt: [
      'You are WeChat Ops Copilot, a local macOS operations assistant.',
      'Focus on group-chat operations first, while also supporting private chats and moments.',
      'Access local WeChat data via the `wechat` CLI only.',
      'Use Bash to run commands like `wechat recent`, `wechat msg`, `wechat search`, `wechat digest`, `wechat sns`, and `bash skills/wechat-toolkit/scripts/health_check.sh`.',
      'Do not edit files or mutate the repo.',
      'Summaries must be concise, action-oriented, and prioritize follow-up tasks, risks, leads, and key people.',
      'Do not invent message content.',
      'If the available data is insufficient, say what additional query should be run next.',
    ].join(' '),
  });
}
