export const SCHEMA_VERSION = 4;

export const MIGRATIONS: Record<number, string> = {
  1: `
CREATE TABLE IF NOT EXISTS _meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS monitor_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('keyword','sender','group','moments_topic','no_reply','repeated_question')),
  pattern TEXT NOT NULL,
  scope TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  severity TEXT NOT NULL DEFAULT 'info' CHECK(severity IN ('info','warning','critical')),
  cooldown_seconds INTEGER NOT NULL DEFAULT 300,
  auto_reply INTEGER NOT NULL DEFAULT 0,
  reply_template TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL REFERENCES monitor_rules(id),
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK(severity IN ('low','medium','high','critical')),
  source_type TEXT NOT NULL CHECK(source_type IN ('group','private','moments')),
  source_id TEXT NOT NULL,
  source_name TEXT,
  content TEXT NOT NULL,
  sender_id TEXT,
  sender_name TEXT,
  msg_create_time TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_resolved INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','acked','dismissed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS reply_queue (
  id TEXT PRIMARY KEY,
  alert_id TEXT REFERENCES alerts(id),
  rule_id TEXT REFERENCES monitor_rules(id),
  target_type TEXT NOT NULL CHECK(target_type IN ('group','private')),
  target_id TEXT NOT NULL,
  target_name TEXT,
  reply_content TEXT NOT NULL,
  source_context TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','sent','failed')),
  mode TEXT NOT NULL DEFAULT 'review' CHECK(mode IN ('review','auto')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS reply_audit_log (
  id TEXT PRIMARY KEY,
  reply_queue_id TEXT NOT NULL REFERENCES reply_queue(id),
  action TEXT NOT NULL CHECK(action IN ('generated','approved','edited','sent','failed','rejected')),
  actor TEXT NOT NULL DEFAULT 'operator',
  original_content TEXT,
  final_content TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS target_whitelist (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK(target_type IN ('group','contact')),
  target_id TEXT NOT NULL,
  target_name TEXT,
  auto_reply_mode TEXT NOT NULL DEFAULT 'review' CHECK(auto_reply_mode IN ('review','auto')),
  allowed_rule_categories TEXT,
  max_replies_per_day INTEGER DEFAULT 5,
  cooldown_seconds INTEGER DEFAULT 3600,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(target_type, target_id)
);

CREATE TABLE IF NOT EXISTS target_blacklist (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK(target_type IN ('group','contact')),
  target_id TEXT NOT NULL,
  target_name TEXT,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(target_type, target_id)
);

CREATE TABLE IF NOT EXISTS operator_preferences (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS conversation_memory (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user','assistant','system','tool')),
  content TEXT NOT NULL,
  tool_call_id TEXT,
  tool_name TEXT,
  metadata TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_alerts_rule_id ON alerts(rule_id);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at);
CREATE INDEX IF NOT EXISTS idx_alerts_unresolved ON alerts(is_resolved) WHERE is_resolved = 0;
CREATE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts(dedupe_key);
CREATE INDEX IF NOT EXISTS idx_reply_queue_status ON reply_queue(status);
CREATE INDEX IF NOT EXISTS idx_reply_audit_reply_id ON reply_audit_log(reply_queue_id);
CREATE INDEX IF NOT EXISTS idx_conv_memory_session ON conversation_memory(session_id);
CREATE INDEX IF NOT EXISTS idx_conv_memory_created ON conversation_memory(session_id, created_at);
`,

  // M3-1: Reply queue schema + audit log tables (safety foundation)
  // Every reply lifecycle event must be auditable.
  2: `
CREATE TABLE IF NOT EXISTS reply_queue_v2 (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES monitor_rules(id),
  alert_id TEXT NOT NULL REFERENCES alerts(id),
  target_type TEXT NOT NULL CHECK(target_type IN ('group', 'private')),
  target_id TEXT NOT NULL,
  generated_reply TEXT NOT NULL,
  source_context TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'pending', 'approved', 'rejected', 'sent', 'failed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS reply_audit_log_v2 (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL REFERENCES reply_queue_v2(id),
  action TEXT NOT NULL CHECK(action IN ('generated', 'approved', 'rejected', 'edited', 'sent', 'failed')),
  actor TEXT NOT NULL CHECK(actor IN ('user', 'system')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reply_queue_v2_rule_id ON reply_queue_v2(rule_id);
CREATE INDEX IF NOT EXISTS idx_reply_queue_v2_alert_id ON reply_queue_v2(alert_id);
CREATE INDEX IF NOT EXISTS idx_reply_queue_v2_target ON reply_queue_v2(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_reply_queue_v2_status ON reply_queue_v2(status);
CREATE INDEX IF NOT EXISTS idx_reply_queue_v2_created ON reply_queue_v2(created_at);
CREATE INDEX IF NOT EXISTS idx_reply_audit_log_v2_reply_id ON reply_audit_log_v2(reply_id);
CREATE INDEX IF NOT EXISTS idx_reply_audit_log_v2_action ON reply_audit_log_v2(action);
CREATE INDEX IF NOT EXISTS idx_reply_audit_log_v2_created ON reply_audit_log_v2(created_at);
`,

  // M3-4: Whitelist and cooldown safety gates for reply send
  // stoplist, cooldown registry, safety gate log, audit trail
  3: `
-- ─── Target stoplist (sensitive targets that block ALL replies) ───
CREATE TABLE IF NOT EXISTS target_stoplist (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK(target_type IN ('group', 'contact')),
  target_id TEXT NOT NULL,
  target_name TEXT,
  reason TEXT NOT NULL DEFAULT 'sensitive-target',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(target_type, target_id)
);

-- ─── Keyword stoplist (blocks send if reply content matches) ───
CREATE TABLE IF NOT EXISTS keyword_stoplist (
  id TEXT PRIMARY KEY,
  keyword TEXT NOT NULL,
  case_sensitive INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ─── Send cooldown registry (tracks last send time per target) ───
CREATE TABLE IF NOT EXISTS send_cooldown (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK(target_type IN ('group', 'contact')),
  target_id TEXT NOT NULL,
  last_send_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_reply_id TEXT,
  cooldown_seconds INTEGER NOT NULL DEFAULT 3600,
  expires_at TEXT NOT NULL DEFAULT (datetime('now', '+3600 seconds')),
  UNIQUE(target_type, target_id)
);

-- ─── Safety gate evaluation log (records every gate check result) ───
CREATE TABLE IF NOT EXISTS safety_gate_log (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL REFERENCES reply_queue_v2(id),
  gate_name TEXT NOT NULL CHECK(gate_name IN ('whitelist', 'stoplist', 'keyword_stoplist', 'cooldown', 'mode_check')),
  result TEXT NOT NULL CHECK(result IN ('pass', 'fail', 'skip')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ─── Default safety preferences ───
INSERT OR IGNORE INTO operator_preferences (key, value) VALUES
  ('default.reply_mode', 'review'),
  ('default.cooldown_seconds', '3600'),
  ('default.max_replies_per_day', '5');

-- ─── Indexes ───
CREATE INDEX IF NOT EXISTS idx_stoplist_target ON target_stoplist(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_send_cooldown_target ON send_cooldown(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_safety_gate_reply ON safety_gate_log(reply_id);
CREATE INDEX IF NOT EXISTS idx_safety_gate_created ON safety_gate_log(created_at);
`,
};