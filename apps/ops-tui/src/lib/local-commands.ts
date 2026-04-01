import type { OpsTuiConfig } from '../config/app-config.js';
import { maskSecret, configPath } from '../config/app-config.js';
import { runHealthCheck, runWechatCli } from './wechat-cli.js';

function padEnd(str: string, targetLength: number): string {
  return str.padEnd(targetLength);
}

function truncateStr(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  return str.slice(0, maxLength - 3) + '...';
}

type LocalCommandResult = {
  text: string;
  status?: string;
  reopenSetup?: boolean;
};

function splitArgs(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: 'single' | 'double' | null = null;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote === 'single') {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === 'double') {
      if (ch === '"') quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'") {
      quote = 'single';
      continue;
    }
    if (ch === '"') {
      quote = 'double';
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (current) args.push(current);
  return args;
}

function helpText(config: OpsTuiConfig | null): string {
  const lines = [
    'Slash commands:',
    '',
    '  /config                      Show current LLM config summary',
    '  /digest [days]               Read important-group digest',
    '  /groups [keyword]            List groups or fuzzy-search groups',
    '  /health                      Run health check',
    '  /help                        Show this help',
    '  /msg <keyword> [days] [n]    Fetch group messages',
    '  /notify                      Read moments notifications',
    '  /recent [limit]              Show recent sessions',
    '  /search <kw> [days] [n]      Search messages',
    '  /setup                       Re-open configuration wizard',
    '  /sns [days]                  Read moments timeline',
    '  /wechat <args...>            Pass through to the local wechat CLI',
  ];

  if (!config) {
    lines.push('', 'No LLM config found yet. Complete setup to enable agent mode.');
  } else if (config.apiCompatibility !== 'anthropic-compatible') {
    lines.push('', 'Current provider is not anthropic-compatible, so chat falls back to slash commands.');
  }

  return lines.join('\n');
}

export async function executeLocalCommand(input: string, config: OpsTuiConfig | null): Promise<LocalCommandResult> {
  const trimmed = input.trim();
  if (!trimmed) {
    return { text: 'Empty input', status: 'Idle' };
  }

  if (!trimmed.startsWith('/')) {
    return {
      text: config?.apiCompatibility === 'anthropic-compatible'
        ? 'Agent mode is unavailable right now. Try again after config is loaded, or use /help.'
        : 'This provider currently uses slash-command fallback. Use /help or /setup.',
      status: 'Fallback',
    };
  }

  const [command, ...rest] = splitArgs(trimmed.slice(1));
  const name = (command || '').toLowerCase();

  switch (name) {
    case 'help':
      return { text: helpText(config), status: 'Help' };
    case 'setup':
      return { text: 'Re-opening setup wizard...', status: 'Setup', reopenSetup: true };
    case 'clear-test':
      // This is handled by reopening /setup which resets state
      return { text: 'Use /setup to re-enter wizard. Test results will reset automatically.', status: 'Info' };
    case 'config':
      if (!config) {
        return { text: 'No config found. Run /setup to configure the app.', status: 'Config missing' };
      }
      const meta = config.modelMetadata ?? {};
      const contextStr = typeof meta.contextWindow === 'number' ? `${meta.contextWindow.toLocaleString()} tokens` : '(unknown)';
      const outputStr = typeof meta.maxOutputTokens === 'number' ? `${meta.maxOutputTokens.toLocaleString()} tokens` : '(unknown)';
      return {
        text: [
          '',
          '┌───────────────────────────────────────────┐',
          '│           Current Configuration           │',
          '├───────────────────────────────────────────┤',
          `│  Status:        ${config.apiCompatibility === 'anthropic-compatible' ? '✓ Agent mode enabled   ' : '✗ Slash fallback only  '} │`,
          '├──────────────┬────────────────────────────┤',
          `│  Base URL     │ ${padEnd(truncateStr(config.baseUrl, 32), 28)} │`,
          `│  API Key      │ ${padEnd(maskSecret(config.apiKey), 28)} │`,
          `│  Model        │ ${padEnd(truncateStr(config.model, 32), 28)} │`,
          `│  Context      │ ${padEnd(contextStr, 28)} │`,
          `│  Max Output   │ ${padEnd(outputStr, 28)} │`,
          '└──────────────┴────────────────────────────┘',
          '',
          `  Config file: ${configPath}`,
          `  Last updated: ${config.updatedAt}`,
        ].join('\n'),
        status: 'Config',
      };
    case 'recent': {
      const limit = rest[0] ?? '10';
      return { text: await runWechatCli(['recent', limit]), status: 'recent' };
    }
    case 'groups': {
      if (rest.length > 0) {
        return { text: await runWechatCli(['groups', 'search', rest.join(' ')]), status: 'groups search' };
      }
      return { text: await runWechatCli(['groups']), status: 'groups' };
    }
    case 'msg': {
      if (rest.length < 1) {
        return { text: 'Usage: /msg <groupKeyword> [days] [limit]', status: 'Invalid command' };
      }
      const [groupKeyword, days = '3', limit = '200'] = rest;
      return {
        text: await runWechatCli(['msg', groupKeyword, days, '--limit', limit]),
        status: 'group messages',
      };
    }
    case 'search': {
      if (rest.length < 1) {
        return { text: 'Usage: /search <keyword> [days] [limit]', status: 'Invalid command' };
      }
      const [keyword, days = '7', limit = '50'] = rest;
      return {
        text: await runWechatCli(['search', keyword, days, '--limit', limit]),
        status: 'message search',
      };
    }
    case 'digest': {
      const days = rest[0] ?? '1';
      return { text: await runWechatCli(['digest', days]), status: 'digest' };
    }
    case 'sns': {
      const days = rest[0] ?? '1';
      return { text: await runWechatCli(['sns', days, '--all', '--compact']), status: 'moments' };
    }
    case 'notify':
      return { text: await runWechatCli(['sns', 'notify']), status: 'moments notify' };
    case 'health':
      return { text: await runHealthCheck(), status: 'health' };
    case 'wechat':
      if (rest.length === 0) {
        return { text: 'Usage: /wechat <args...>', status: 'Invalid command' };
      }
      return { text: await runWechatCli(rest), status: 'wechat raw' };
    default:
      return { text: `Unknown command: /${name}\n\n${helpText(config)}`, status: 'Unknown command' };
  }
}
