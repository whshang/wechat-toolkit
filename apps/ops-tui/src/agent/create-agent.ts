import { createAgent, getAllBaseTools } from '@shipany/open-agent-sdk';

import type { OpsTuiConfig } from '../config/app-config.js';
import { WECHAT_OPS_SYSTEM_PROMPT } from '../core/agent-policy.js';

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
    systemPrompt: WECHAT_OPS_SYSTEM_PROMPT,
  });
}
