import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-inbox-check-'));
const metadataDb = path.join(tmpDir, 'metadata.db');
process.env.WECHAT_TOOLKIT_METADATA_DB = metadataDb;

const { listActiveAlerts, ackAlerts, dismissAlerts } = await import('../src/storage/alerts.ts');

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function setupDb(): Database.Database {
  const db = new Database(metadataDb);
  db.exec(`
    CREATE TABLE monitor_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      config TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      match_count INTEGER NOT NULL DEFAULT 0,
      last_triggered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_id INTEGER NOT NULL,
      alert_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_name TEXT,
      content TEXT NOT NULL,
      sender_id TEXT,
      sender_name TEXT,
      msg_create_time TEXT,
      dedupe_key TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      created_at TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      is_resolved INTEGER NOT NULL DEFAULT 0,
      resolved_at TEXT
    );
  `);

  db.prepare('INSERT INTO monitor_rules (id, type, config) VALUES (?, ?, ?)').run(1, 'keyword_match', '{"keywords":["urgent"]}');
  db.prepare('INSERT INTO monitor_rules (id, type, config) VALUES (?, ?, ?)').run(2, 'sender_match', '{"senders":["Alice"]}');
  db.prepare('INSERT INTO monitor_rules (id, type, config) VALUES (?, ?, ?)').run(3, 'group_match', '{"group_ids":["room-1"]}');

  const insert = db.prepare(`
    INSERT INTO alerts (
      id, rule_id, alert_type, severity, source_type, source_id, source_name,
      content, sender_id, sender_name, msg_create_time, dedupe_key, status,
      created_at, is_read, is_resolved, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insert.run(101, 1, 'keyword_match', 'high', 'group', 'room-1', 'Alpha Room', 'urgent pricing issue', 'wxid-a', 'Alice', '2026-04-02 10:00:00', 'dk-1', 'new', '2026-04-02 10:01:00', 0, 0, null);
  insert.run(102, 2, 'sender_match', 'critical', 'private', 'user-1', 'Bob DM', 'vip escalation', 'wxid-b', 'Bob', '2026-04-02 10:02:00', 'dk-2', 'acked', '2026-04-02 10:03:00', 1, 0, null);
  insert.run(103, 3, 'group_match', 'medium', 'moments', 'moments-1', 'Moments Feed', 'brand mention', 'wxid-c', 'Carol', '2026-04-02 10:04:00', 'dk-3', 'new', '2026-04-02 10:05:00', 0, 0, null);
  insert.run(104, 1, 'keyword_match', 'critical', 'group', 'room-2', 'Zulu Room', 'duplicate should be invisible when dismissed', 'wxid-d', 'Dora', '2026-04-02 10:06:00', 'dk-dismissed', 'dismissed', '2026-04-02 10:07:00', 1, 1, '2026-04-02 10:08:00');

  return db;
}

const db = setupDb();

try {
  const all = listActiveAlerts({ limit: 20 });
  assert(all.length === 3, `expected 3 active alerts, got ${all.length}`);
  assert(all[0]?.severity === 'critical', 'default sort should show critical first');

  const severityOnly = listActiveAlerts({ severity: 'high', limit: 20 });
  assert(severityOnly.length === 1 && severityOnly[0]?.id === 101, 'severity filter should return only the high alert');

  const newOnly = listActiveAlerts({ status: 'new', limit: 20 });
  assert(newOnly.map((a) => a.id).join(',') === '101,103', `status=new mismatch: ${newOnly.map((a) => a.id).join(',')}`);

  const ackedOnly = listActiveAlerts({ status: 'acked', limit: 20 });
  assert(ackedOnly.length === 1 && ackedOnly[0]?.id === 102, 'status=acked should return only acked rows');

  const sourceOnly = listActiveAlerts({ source_type: 'private', limit: 20 });
  assert(sourceOnly.length === 1 && sourceOnly[0]?.id === 102, 'source filter should return only the private alert');

  const ruleOnly = listActiveAlerts({ alert_type: 'group_match', limit: 20 });
  assert(ruleOnly.length === 1 && ruleOnly[0]?.id === 103, 'rule filter should return only matching rule type');

  const bySource = listActiveAlerts({ sort_by: 'source', limit: 20 });
  assert(bySource.map((a) => a.id).join(',') === '101,102,103', `source sort order mismatch: ${bySource.map((a) => a.id).join(',')}`);

  const byRule = listActiveAlerts({ sort_by: 'rule', limit: 20 });
  assert(byRule.map((a) => a.id).join(',') === '103,101,102', `rule sort order mismatch: ${byRule.map((a) => a.id).join(',')}`);

  const bulkAckChanged = ackAlerts({ status: 'new' });
  assert(bulkAckChanged === 2, `bulk ack should change 2 rows, got ${bulkAckChanged}`);
  const afterBulkAck = listActiveAlerts({ status: 'acked', sort_by: 'newest', limit: 20 });
  assert(afterBulkAck.length === 3, `expected 3 acked alerts after bulk ack, got ${afterBulkAck.length}`);

  const bulkDismissChanged = dismissAlerts({ source_type: 'group', status: 'active' });
  assert(bulkDismissChanged === 1, `bulk dismiss should change 1 remaining group alert, got ${bulkDismissChanged}`);
  const remainingActive = listActiveAlerts({ status: 'active', limit: 20 });
  assert(remainingActive.length === 2, `expected 2 active alerts after bulk dismiss, got ${remainingActive.length}`);

  const dedupeInsert = db.prepare(`
    INSERT INTO alerts (
      id, rule_id, alert_type, severity, source_type, source_id, source_name,
      content, sender_id, sender_name, msg_create_time, dedupe_key, status,
      created_at, is_read, is_resolved, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  dedupeInsert.run(105, 1, 'keyword_match', 'high', 'group', 'room-1', 'Alpha Room', 'urgent pricing issue', 'wxid-a', 'Alice', '2026-04-02 10:00:00', 'dk-1', 'dismissed', '2026-04-02 10:09:00', 1, 1, '2026-04-02 10:10:00');
  const dedupedView = listActiveAlerts({ alert_type: 'keyword_match', source_type: 'group', status: 'active', limit: 20 });
  assert(dedupedView.length === 0, 'dismissed duplicate should not create any active duplicate inbox queue item after bulk dismiss');

  console.log(`OK inbox-alerts-check metadataDb=${metadataDb}`);
} finally {
  db.close();
}