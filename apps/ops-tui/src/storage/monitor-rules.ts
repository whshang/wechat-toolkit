import Database from 'better-sqlite3';
import { metadataDbPath } from '../lib/paths.js';

export type RuleType =
  | 'keyword_match'
  | 'sender_match'
  | 'group_match'
  | 'moments_topic'
  | 'no_reply_timeout'
  | 'repeated_question';

export const VALID_RULE_TYPES: RuleType[] = [
  'keyword_match',
  'sender_match',
  'group_match',
  'moments_topic',
  'no_reply_timeout',
  'repeated_question',
];

export const RULE_TYPE_LABEL: Record<RuleType, string> = {
  keyword_match: 'Keyword Match',
  sender_match: 'Sender Match',
  group_match: 'Group Match',
  moments_topic: 'Moments Topic',
  no_reply_timeout: 'No-Reply Timeout',
  repeated_question: 'Repeated Question',
};

export interface MonitorRule {
  id: number;
  type: RuleType;
  config: Record<string, unknown>;
  enabled: boolean;
  match_count: number;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MonitorTimelineEvent {
  id: number;
  rule_id: number;
  alert_type: string;
  severity: string;
  source_type: string;
  source_name: string | null;
  content: string;
  sender_name: string | null;
  created_at: string;
}

function getMonitorDb(readOnly = false): Database.Database {
  return new Database(metadataDbPath(), readOnly ? { readonly: true } : undefined);
}

function rowToRule(row: {
  id: number;
  type: string;
  config: string;
  enabled: number;
  match_count: number;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}): MonitorRule {
  return {
    id: row.id,
    type: row.type as RuleType,
    config: JSON.parse(row.config) as Record<string, unknown>,
    enabled: Boolean(row.enabled),
    match_count: row.match_count,
    last_triggered_at: row.last_triggered_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listRules(options?: { ruleType?: RuleType; enabledOnly?: boolean }): MonitorRule[] {
  const db = getMonitorDb(true);
  try {
    let sql = 'SELECT * FROM monitor_rules';
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (options?.ruleType) {
      conditions.push('type = ?');
      params.push(options.ruleType);
    }
    if (options?.enabledOnly) {
      conditions.push('enabled = 1');
    }
    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }
    sql += ' ORDER BY created_at DESC';
    const rows = db.prepare(sql).all(...params) as Array<{
      id: number;
      type: string;
      config: string;
      enabled: number;
      match_count: number;
      last_triggered_at: string | null;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => rowToRule(row));
  } finally {
    db.close();
  }
}

export function getRuleById(id: number): MonitorRule | undefined {
  const db = getMonitorDb(true);
  try {
    const row = db.prepare('SELECT * FROM monitor_rules WHERE id = ?').get(id) as {
      id: number;
      type: string;
      config: string;
      enabled: number;
      match_count: number;
      last_triggered_at: string | null;
      created_at: string;
      updated_at: string;
    } | undefined;
    if (!row) return undefined;
    return rowToRule(row);
  } finally {
    db.close();
  }
}

export function addRule(ruleType: RuleType, config: Record<string, unknown>): MonitorRule {
  const db = getMonitorDb();
  try {
    validateConfig(ruleType, config);
    const configJson = JSON.stringify(config);
    const result = db
      .prepare('INSERT INTO monitor_rules (type, config) VALUES (?, ?)')
      .run(ruleType, configJson);
    const newId = result.lastInsertRowid as number;
    return getRuleWithDb(db, newId)!;
  } finally {
    db.close();
  }
}

export function editRule(
  id: number,
  updates: { ruleType?: RuleType; config?: Record<string, unknown> },
): MonitorRule | undefined {
  const db = getMonitorDb();
  try {
    const existing = getRuleWithDb(db, id);
    if (!existing) return undefined;
    const setClauses: string[] = [];
    const params: unknown[] = [];
    const finalType = updates.ruleType || existing.type;
    if (updates.ruleType) {
      setClauses.push('type = ?');
      params.push(updates.ruleType);
    }
    if (updates.config) {
      validateConfig(finalType, updates.config);
      setClauses.push('config = ?');
      params.push(JSON.stringify(updates.config));
    } else if (updates.ruleType && updates.ruleType !== existing.type) {
      validateConfig(finalType, existing.config);
      setClauses.push('config = ?');
      params.push(JSON.stringify(existing.config));
    }
    if (setClauses.length === 0) return existing;
    setClauses.push("updated_at = datetime('now')");
    params.push(id);
    db.prepare(
      `UPDATE monitor_rules SET ${setClauses.join(', ')} WHERE id = ?`,
    ).run(...params);
    return getRuleWithDb(db, id);
  } finally {
    db.close();
  }
}

export function toggleRule(id: number, enabled: boolean): MonitorRule | undefined {
  const db = getMonitorDb();
  try {
    const existing = getRuleWithDb(db, id);
    if (!existing) return undefined;
    db.prepare(
      "UPDATE monitor_rules SET enabled = ?, updated_at = datetime('now') WHERE id = ?",
    ).run(enabled ? 1 : 0, id);
    return getRuleWithDb(db, id);
  } finally {
    db.close();
  }
}

export function deleteRule(id: number): boolean {
  const db = getMonitorDb();
  try {
    const result = db.prepare('DELETE FROM monitor_rules WHERE id = ?').run(id);
    return (result.changes ?? 0) > 0;
  } finally {
    db.close();
  }
}

export function resetMatchCount(id: number): MonitorRule | undefined {
  const db = getMonitorDb();
  try {
    const existing = getRuleWithDb(db, id);
    if (!existing) return undefined;
    db.prepare(
      "UPDATE monitor_rules SET match_count = 0, updated_at = datetime('now') WHERE id = ?",
    ).run(id);
    return getRuleWithDb(db, id);
  } finally {
    db.close();
  }
}

export function getRuleTimeline(ruleId: number, limit = 20): MonitorTimelineEvent[] {
  const db = getMonitorDb(true);
  const limitClause = 'LIMIT ' + String(limit);
  try {
    return db
      .prepare(
        'SELECT id, rule_id, alert_type, severity, source_type, source_name, content, sender_name, created_at FROM alerts WHERE rule_id = ? ORDER BY created_at DESC ' + limitClause,
      )
      .all(ruleId) as MonitorTimelineEvent[];
  } finally {
    db.close();
  }
}

export function getRecentEvents(limit = 20): MonitorTimelineEvent[] {
  const db = getMonitorDb(true);
  const limitClause = 'LIMIT ' + String(limit);
  try {
    return db
      .prepare(
        'SELECT id, rule_id, alert_type, severity, source_type, source_name, content, sender_name, created_at FROM alerts ORDER BY created_at DESC ' + limitClause,
      )
      .all() as MonitorTimelineEvent[];
  } finally {
    db.close();
  }
}

const DEFAULT_COOLDOWN_SECONDS: Record<RuleType, number> = {
  keyword_match: 60,
  sender_match: 120,
  group_match: 300,
  moments_topic: 300,
  no_reply_timeout: 600,
  repeated_question: 300,
};

export function getCooldownStatus(rule: MonitorRule): {
  inCooldown: boolean;
  remainingSeconds: number | null;
  cooldownSeconds: number;
} {
  const cooldownSeconds = DEFAULT_COOLDOWN_SECONDS[rule.type] ?? 300;
  if (!rule.last_triggered_at) {
    return { inCooldown: false, remainingSeconds: null, cooldownSeconds };
  }
  const triggered = new Date(rule.last_triggered_at.replace(' ', 'T') + 'Z').getTime();
  const now = Date.now();
  const elapsed = Math.floor((now - triggered) / 1000);
  if (elapsed < cooldownSeconds) {
    return {
      inCooldown: true,
      remainingSeconds: cooldownSeconds - elapsed,
      cooldownSeconds,
    };
  }
  return { inCooldown: false, remainingSeconds: 0, cooldownSeconds };
}

function validateConfig(ruleType: RuleType, config: Record<string, unknown>): void {
  switch (ruleType) {
    case 'keyword_match': {
      const kw = (config as { keywords?: unknown })['keywords'];
      if (!Array.isArray(kw) || (kw as string[]).length === 0) {
        throw new Error("keyword_match config requires a non-empty 'keywords' list");
      }
      break;
    }
    case 'sender_match': {
      const s = (config as { senders?: unknown })['senders'];
      if (!Array.isArray(s) || (s as string[]).length === 0) {
        throw new Error("sender_match config requires a non-empty 'senders' list");
      }
      break;
    }
    case 'group_match': {
      const g = (config as { group_ids?: unknown })['group_ids'];
      if (!Array.isArray(g) || (g as string[]).length === 0) {
        throw new Error("group_match config requires a non-empty 'group_ids' list");
      }
      break;
    }
    case 'moments_topic': {
      const t = (config as { topics?: unknown })['topics'];
      if (!Array.isArray(t) || (t as string[]).length === 0) {
        throw new Error("moments_topic config requires a non-empty 'topics' list");
      }
      break;
    }
    case 'no_reply_timeout': {
      const to = (config as { timeout_seconds?: unknown })['timeout_seconds'];
      if (typeof to !== 'number' || to <= 0) {
        throw new Error("no_reply_timeout config requires a positive 'timeout_seconds' number");
      }
      break;
    }
    case 'repeated_question': {
      const ws = (config as { window_seconds?: unknown; min_occurrences?: unknown })['window_seconds'];
      const mo = (config as { window_seconds?: unknown; min_occurrences?: unknown })['min_occurrences'];
      if (typeof ws !== 'number' || ws <= 0) {
        throw new Error("repeated_question config requires a positive 'window_seconds' number");
      }
      if (typeof mo !== 'number' || mo < 2) {
        throw new Error("repeated_question config requires 'min_occurrences' >= 2");
      }
      break;
    }
  }
}

function getRuleWithDb(db: Database.Database, id: number): MonitorRule | undefined {
  const row = db
    .prepare('SELECT * FROM monitor_rules WHERE id = ?')
    .get(id) as {
      id: number;
      type: string;
      config: string;
      enabled: number;
      match_count: number;
      last_triggered_at: string | null;
      created_at: string;
      updated_at: string;
    } | undefined;
  if (!row) return undefined;
  return rowToRule(row);
}
