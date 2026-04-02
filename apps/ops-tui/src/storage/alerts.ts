import Database from 'better-sqlite3';
import { metadataDbPath } from '../lib/paths.js';

// Alert row type
export interface AlertRow {
  id: number;
  rule_id: number;
  alert_type: string;
  severity: string;     // 'low' | 'medium' | 'high' | 'critical'
  source_type: string;  // 'group' | 'private' | 'moments'
  source_id: string;
  source_name: string | null;
  content: string;
  sender_id: string | null;
  sender_name: string | null;
  msg_create_time: string | null;
  dedupe_key: string | null;
  status: string;       // 'new' | 'acked' | 'dismissed'
  created_at: string;
  is_read: number;
  is_resolved: number;
  resolved_at: string | null;
}

// Alert filter options
export interface AlertFilter {
  rule_id?: number;
  source_type?: 'group' | 'private' | 'moments';
  severity?: string;
  alert_type?: string;
  status?: 'new' | 'acked' | 'dismissed' | 'active';
  sort_by?: 'severity' | 'source' | 'rule' | 'newest';
  limit?: number;
  offset?: number;
}

/** Severity ordering for display (higher = more urgent). */
export const SEVERITY_ORDER: Record<string, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

/** Human-friendly labels for severity levels. */
export const SEVERITY_LABEL: Record<string, string> = {
  critical: 'CRITICAL',
  high: 'HIGH',
  medium: 'MEDIUM',
  low: 'LOW',
};

/** Color mapping for severity levels in the TUI. */
export const SEVERITY_COLOR: Record<string, string> = {
  critical: 'redBright',
  high: 'red',
  medium: 'yellow',
  low: 'gray',
};

/** Get a connection to the metadata.db (shared with Python services). */
function getAlertDb(): Database.Database {
  return new Database(metadataDbPath(), { readonly: true });
}

/** Get all active (new/acked) alerts with optional filters, sorted by severity desc. */
export function listActiveAlerts(filter: AlertFilter = {}): AlertRow[] {
  const db = getAlertDb();
  try {
    let sql = 'SELECT * FROM alerts WHERE 1 = 1';
    const params: any[] = [];

    if (!filter.status || filter.status === 'active') {
      sql += " AND status IN ('new', 'acked')";
    }

    if (filter.rule_id !== undefined) {
      sql += ' AND rule_id = ?';
      params.push(filter.rule_id);
    }
    if (filter.source_type) {
      sql += ' AND source_type = ?';
      params.push(filter.source_type);
    }
    if (filter.severity) {
      sql += ' AND severity = ?';
      params.push(filter.severity);
    }
    if (filter.alert_type) {
      sql += ' AND alert_type = ?';
      params.push(filter.alert_type);
    }
    if (filter.status && filter.status !== 'active') {
      sql += ' AND status = ?';
      params.push(filter.status);
    }

    const severityOrder = `CASE severity
      WHEN 'critical' THEN 0
      WHEN 'high' THEN 1
      WHEN 'medium' THEN 2
      WHEN 'low' THEN 3
      ELSE 4
    END`;
    const sourceOrder = `CASE source_type
      WHEN 'group' THEN 0
      WHEN 'private' THEN 1
      WHEN 'moments' THEN 2
      ELSE 3
    END`;

    switch (filter.sort_by ?? 'severity') {
      case 'source':
        sql += ` ORDER BY ${sourceOrder}, source_name COLLATE NOCASE ASC, ${severityOrder}, created_at DESC`;
        break;
      case 'rule':
        sql += ` ORDER BY alert_type COLLATE NOCASE ASC, ${severityOrder}, created_at DESC`;
        break;
      case 'newest':
        sql += ' ORDER BY created_at DESC';
        break;
      case 'severity':
      default:
        sql += ` ORDER BY ${severityOrder}, created_at DESC`;
        break;
    }

    const limit = filter.limit ?? 200;
    const offset = filter.offset ?? 0;
    sql += ` LIMIT ${limit} OFFSET ${offset}`;

    return db.prepare(sql).all(...params) as AlertRow[];
  } finally {
    db.close();
  }
}

function getWritableAlertDb(): Database.Database {
  return new Database(metadataDbPath());
}

function buildFilterWhere(filter: AlertFilter = {}): { sql: string; params: unknown[] } {
  let sql = ' WHERE 1 = 1';
  const params: unknown[] = [];

  if (!filter.status || filter.status === 'active') {
    sql += " AND status IN ('new', 'acked')";
  }
  if (filter.rule_id !== undefined) {
    sql += ' AND rule_id = ?';
    params.push(filter.rule_id);
  }
  if (filter.source_type) {
    sql += ' AND source_type = ?';
    params.push(filter.source_type);
  }
  if (filter.severity) {
    sql += ' AND severity = ?';
    params.push(filter.severity);
  }
  if (filter.alert_type) {
    sql += ' AND alert_type = ?';
    params.push(filter.alert_type);
  }
  if (filter.status && filter.status !== 'active') {
    sql += ' AND status = ?';
    params.push(filter.status);
  }

  return { sql, params };
}

/** Get count of unresolved (new+acked) alerts. */
export function countUnresolvedAlerts(): number {
  const db = getAlertDb();
  try {
    const row = db.prepare(
      "SELECT COUNT(*) as cnt FROM alerts WHERE status IN ('new', 'acked')",
    ).get() as { cnt: number };
    return row.cnt ?? 0;
  } finally {
    db.close();
  }
}

/** Get alert counts by severity (for badge display). */
export function countAlertsBySeverity(): Record<string, number> {
  const db = getAlertDb();
  try {
    const rows = db.prepare(
      "SELECT severity, COUNT(*) as cnt FROM alerts WHERE status IN ('new', 'acked') GROUP BY severity",
    ).all() as { severity: string; cnt: number }[];
    const result: Record<string, number> = {};
    for (const row of rows) {
      result[row.severity] = row.cnt;
    }
    return result;
  } finally {
    db.close();
  }
}

/** Acknowledge an alert (new -> acked). */
export function ackAlert(alertId: number): boolean {
  const db = new Database(metadataDbPath());
  try {
    const stmt = db.prepare(
      "UPDATE alerts SET status = 'acked', is_read = 1 WHERE id = ? AND status IN ('new', 'acked')",
    );
    const result = stmt.run(alertId);
    return result.changes > 0;
  } finally {
    db.close();
  }
}

/** Dismiss an alert (new/acked -> dismissed). */
export function dismissAlert(alertId: number): boolean {
  const db = getWritableAlertDb();
  try {
    const stmt = db.prepare(
      "UPDATE alerts SET status = 'dismissed', is_resolved = 1, resolved_at = datetime('now') WHERE id = ? AND status IN ('new', 'acked')",
    );
    const result = stmt.run(alertId);
    return result.changes > 0;
  } finally {
    db.close();
  }
}

/** Bulk acknowledge alerts in the current filtered queue. */
export function ackAlerts(filter: AlertFilter = {}): number {
  const db = getWritableAlertDb();
  try {
    const where = buildFilterWhere({ ...filter, status: filter.status ?? 'active' });
    const stmt = db.prepare(
      `UPDATE alerts SET status = 'acked', is_read = 1${where.sql} AND status = 'new'`,
    );
    const result = stmt.run(...where.params);
    return result.changes ?? 0;
  } finally {
    db.close();
  }
}

/** Bulk dismiss alerts in the current filtered queue. */
export function dismissAlerts(filter: AlertFilter = {}): number {
  const db = getWritableAlertDb();
  try {
    const where = buildFilterWhere({ ...filter, status: filter.status ?? 'active' });
    const stmt = db.prepare(
      `UPDATE alerts SET status = 'dismissed', is_resolved = 1, resolved_at = datetime('now')${where.sql}`,
    );
    const result = stmt.run(...where.params);
    return result.changes ?? 0;
  } finally {
    db.close();
  }
}
