import { z } from 'zod';

import { runHealthCheck, runWechatCli } from '../lib/wechat-cli.js';

type AgentTool = any;

function asToolResult(data: string, toolUseId: string) {
  return {
    type: 'tool_result',
    tool_use_id: toolUseId,
    content: data,
  };
}

function createReadOnlyTool(config: {
  name: string;
  description: string;
  inputSchema: z.ZodTypeAny;
  run: (input: any) => Promise<string>;
}): AgentTool {
  return {
    name: config.name,
    description: async () => config.description,
    async prompt() {
      return config.description;
    },
    inputSchema: config.inputSchema,
    maxResultSizeChars: 20_000,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isEnabled: () => true,
    userFacingName: () => config.name,
    toAutoClassifierInput: (input: unknown) => JSON.stringify(input),
    async call(input: unknown) {
      const parsed = config.inputSchema.parse(input);
      const data = await config.run(parsed);
      return { data };
    },
    mapToolResultToToolResultBlockParam(data: string, toolUseId: string) {
      return asToolResult(data, toolUseId);
    },
  };
}

export function createWechatTools(): AgentTool[] {
  return [
    createReadOnlyTool({
      name: 'WechatRecentSessions',
      description: 'Read recent WeChat sessions for quick triage.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(10),
      }),
      async run(input) {
        return runWechatCli(['recent', String(input.limit)]);
      },
    }),
    createReadOnlyTool({
      name: 'WechatGroupSearch',
      description: 'Search WeChat groups by fuzzy keyword.',
      inputSchema: z.object({
        keyword: z.string().min(1),
      }),
      async run(input) {
        return runWechatCli(['groups', 'search', input.keyword]);
      },
    }),
    createReadOnlyTool({
      name: 'WechatGroupMessages',
      description: 'Fetch readable text messages from a WeChat group for summary and analysis.',
      inputSchema: z.object({
        groupKeyword: z.string().min(1),
        days: z.number().int().min(1).max(90).default(3),
        limit: z.number().int().min(20).max(5000).default(300),
      }),
      async run(input) {
        return runWechatCli([
          'msg',
          input.groupKeyword,
          String(input.days),
          '--limit',
          String(input.limit),
        ]);
      },
    }),
    createReadOnlyTool({
      name: 'WechatMessageSearch',
      description: 'Search WeChat messages across chats using a keyword and bounded time range.',
      inputSchema: z.object({
        keyword: z.string().min(1),
        days: z.number().int().min(1).max(90).default(7),
        limit: z.number().int().min(1).max(200).default(50),
      }),
      async run(input) {
        return runWechatCli([
          'search',
          input.keyword,
          String(input.days),
          '--limit',
          String(input.limit),
        ]);
      },
    }),
    createReadOnlyTool({
      name: 'WechatDigest',
      description: 'Read the configured important-group digest for a recent time window.',
      inputSchema: z.object({
        days: z.number().int().min(1).max(30).default(1),
      }),
      async run(input) {
        return runWechatCli(['digest', String(input.days)]);
      },
    }),
    createReadOnlyTool({
      name: 'WechatMomentsTimeline',
      description: 'Fetch WeChat moments timeline, usually with all posts for the requested days.',
      inputSchema: z.object({
        days: z.number().int().min(1).max(30).default(1),
        all: z.boolean().default(true),
        compact: z.boolean().default(true),
      }),
      async run(input) {
        const args = ['sns', String(input.days)];
        if (input.all) args.push('--all');
        if (input.compact) args.push('--compact');
        return runWechatCli(args);
      },
    }),
    createReadOnlyTool({
      name: 'WechatMomentsNotifications',
      description: 'Read recent WeChat moments like/comment notifications.',
      inputSchema: z.object({}),
      async run() {
        return runWechatCli(['sns', 'notify']);
      },
    }),
    createReadOnlyTool({
      name: 'WechatHealthCheck',
      description: 'Check local WeChat Toolkit health, keys, config, and environment status.',
      inputSchema: z.object({}),
      async run() {
        return runHealthCheck();
      },
    }),
  ];
}
