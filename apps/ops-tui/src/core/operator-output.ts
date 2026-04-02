import { configPath, maskSecret, type OpsTuiConfig } from '../config/app-config.js';
import { SEVERITY_LABEL, type AlertRow } from '../storage/alerts.js';

export function formatSavedConfigSummary(config: OpsTuiConfig): string {
  const meta = config.modelMetadata ?? {};
  const lines = [
    'Saved config summary',
    '',
    `- Mode: ${config.apiCompatibility}`,
    `- Base URL: ${config.baseUrl}`,
    `- API key: ${maskSecret(config.apiKey)}`,
    `- Model: ${config.model}`,
    `- Provider: ${meta.provider || '(unknown)'}`,
    `- Context window: ${typeof meta.contextWindow === 'number' ? meta.contextWindow.toLocaleString() : '(unknown)'}`,
    `- Max output: ${typeof meta.maxOutputTokens === 'number' ? meta.maxOutputTokens.toLocaleString() : '(unknown)'}`,
    `- Config file: ${configPath}`,
    `- Updated at: ${config.updatedAt}`,
    '',
    'Operator guidance:',
    '- Ask for group summaries with explicit time windows.',
    '- Use /help for direct data access when agent output is insufficient.',
    '- Review inbox and reply queue for actionable follow-up.',
  ];

  return lines.join('\n');
}

export function formatConfigSummary(config: OpsTuiConfig): string {
  const meta = config.modelMetadata ?? {};
  const contextStr = typeof meta.contextWindow === 'number' ? `${meta.contextWindow.toLocaleString()} tokens` : '(unknown)';
  const outputStr = typeof meta.maxOutputTokens === 'number' ? `${meta.maxOutputTokens.toLocaleString()} tokens` : '(unknown)';
  const provider = meta.provider ?? 'anthropic-compatible';

  return [
    'Config summary',
    '──────────────',
    `Status      : ${config.apiCompatibility === 'anthropic-compatible' ? 'Agent mode enabled' : 'Slash fallback only'}`,
    `Provider    : ${provider}`,
    `Base URL    : ${config.baseUrl}`,
    `API Key     : ${maskSecret(config.apiKey)}`,
    `Model       : ${config.model}`,
    `Context     : ${contextStr}`,
    `Max output  : ${outputStr}`,
    `Config file : ${configPath}`,
    `Updated at  : ${config.updatedAt}`,
    '',
    'Operator next actions:',
    '  1. Validate inbox and reply-queue status before acting on summaries.',
    '  2. Use /digest, /msg, or /search when you need raw evidence.',
    '  3. Re-run /setup if the backend or model changes.',
  ].join('\n');
}

export function formatChatConfigBanner(config: OpsTuiConfig | null): string[] {
  if (!config) {
    return [
      'Backend not configured',
      'Run /setup to enable agent mode. Slash commands remain available via /help.',
    ];
  }

  const contextWindow = config.modelMetadata?.contextWindow;
  const maxOutput = config.modelMetadata?.maxOutputTokens;

  return [
    `Model: ${config.model}`,
    `Endpoint: ${config.baseUrl}`,
    `API key: ${maskSecret(config.apiKey)}`,
    `Compatibility: ${config.apiCompatibility}`,
    `Context: ${typeof contextWindow === 'number' ? `${contextWindow.toLocaleString()} tokens` : '(unknown)'}`,
    `Max output: ${typeof maxOutput === 'number' ? `${maxOutput.toLocaleString()} tokens` : '(unknown)'}`,
    'Default operator posture: summarize first, verify with raw data, then act.',
  ];
}

export function formatInboxNavLabel(alertCount: number, alertBadge: { critical: number; high: number; medium: number; low: number }): string {
  if (alertCount === 0) return '2 inbox';
  const parts = ['2 inbox'];
  const badges: string[] = [];
  if (alertBadge.critical > 0) badges.push(`${alertBadge.critical}!`);
  if (alertBadge.high > 0) badges.push(`${alertBadge.high}`);
  if (badges.length === 0 && alertCount > 0) badges.push(`${alertCount}`);
  if (badges.length > 0) parts.push(`[${badges.join(',')}]`);
  return parts.join(' ');
}

export function formatAlertHeadline(alert: AlertRow): string {
  const severity = SEVERITY_LABEL[alert.severity] ?? alert.severity.toUpperCase();
  const source = alert.source_name ?? alert.source_id;
  const sender = alert.sender_name ?? alert.sender_id ?? 'unknown sender';
  return `${severity} · ${alert.alert_type} · ${source} · ${sender}`;
}
