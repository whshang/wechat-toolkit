export const SCHEMA_VERSION = 3;

export const MIGRATIONS: Record<number, string> = {
  1: `
CREATE TABLE IF NOT EXISTS _meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS monitor_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK(type IN (
    'keyword_match',
    'sender_match',
    'group_match',
    'moments_topic',
    'no_reply_timeout',
    'repeated_question'
  )),
  config TEXT NOT NULL CHECK(json_valid(config)),
  enabled INTEGER NOT NULL DEFAULT 1,
  match_count INTEGER NOT NULL DEFAULT 0,
  last_triggered_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL REFERENCES monitor_rules(id),
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK(severity IN ('low', 'medium', 'high', 'critical')),
  source_type TEXT NOT NULL CHECK(source_type IN ('group', 'private', 'moments')),
  source_id TEXT NOT NULL,
  source_name TEXT,
  content TEXT NOT NULL,
  sender_id TEXT,
  sender_name TEXT,
  msg_create_time TEXT,
  dedupe_key TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'acked', 'dismissed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  is_read INTEGER NOT NULL DEFAULT 0,
  is_resolved INTEGER NOT NULL DEFAULT 0,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_monitor_rules_type_enabled ON monitor_rules (type, enabled);
CREATE INDEX IF NOT EXISTS idx_alerts_rule_id ON alerts(rule_id);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at);
CREATE INDEX IF NOT EXISTS idx_alerts_unresolved ON alerts(is_resolved) WHERE is_resolved = 0;
CREATE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts(dedupe_key);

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

CREATE INDEX IF NOT EXISTS idx_conv_memory_session ON conversation_memory(session_id);
CREATE INDEX IF NOT EXISTS idx_conv_memory_created ON conversation_memory(session_id, created_at);

INSERT OR IGNORE INTO operator_preferences (key, value) VALUES ('default.reply_mode', 'review');
INSERT OR IGNORE INTO operator_preferences (key, value) VALUES ('default.cooldown_seconds', '3600');
INSERT OR IGNORE INTO operator_preferences (key, value) VALUES ('default.max_replies_per_day', '5');
`,

  2: `
CREATE TABLE IF NOT EXISTS reply_queue (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  alert_id TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK(target_type IN ('group', 'private')),
  target_id TEXT NOT NULL,
  generated_reply TEXT NOT NULL,
  source_context TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'pending', 'approved', 'rejected', 'sent', 'failed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at TEXT,
  rejected_at TEXT,
  last_error TEXT,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS reply_audit_log (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL REFERENCES reply_queue(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('generated', 'approved', 'rejected', 'edited', 'sent', 'failed')),
  actor TEXT NOT NULL DEFAULT 'user',
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reply_queue_rule_id ON reply_queue(rule_id);
CREATE INDEX IF NOT EXISTS idx_reply_queue_alert_id ON reply_queue(alert_id);
CREATE INDEX IF NOT EXISTS idx_reply_queue_target ON reply_queue(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_reply_queue_status ON reply_queue(status);
CREATE INDEX IF NOT EXISTS idx_reply_queue_created ON reply_queue(created_at);
CREATE INDEX IF NOT EXISTS idx_reply_audit_log_reply_id ON reply_audit_log(reply_id);
CREATE INDEX IF NOT EXISTS idx_reply_audit_log_action ON reply_audit_log(action);
CREATE INDEX IF NOT EXISTS idx_reply_audit_log_created ON reply_audit_log(created_at);
`,

  3: `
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

CREATE TABLE IF NOT EXISTS target_stoplist (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK(target_type IN ('group', 'contact')),
  target_id TEXT NOT NULL,
  target_name TEXT,
  reason TEXT NOT NULL DEFAULT 'sensitive-target',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(target_type, target_id)
);

CREATE TABLE IF NOT EXISTS keyword_stoplist (
  id TEXT PRIMARY KEY,
  keyword TEXT NOT NULL,
  case_sensitive INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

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

CREATE TABLE IF NOT EXISTS safety_gate_log (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL REFERENCES reply_queue(id) ON DELETE CASCADE,
  gate_name TEXT NOT NULL CHECK(gate_name IN ('whitelist', 'stoplist', 'keyword_stoplist', 'cooldown', 'mode_check')),
  result TEXT NOT NULL CHECK(result IN ('pass', 'fail', 'skip')),
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_safety_gate_reply ON safety_gate_log(reply_id);
CREATE INDEX IF NOT EXISTS idx_safety_gate_created ON safety_gate_log(created_at);

INSERT OR IGNORE INTO operator_preferences (key, value) VALUES ('default.reply_mode', 'review');
INSERT OR IGNORE INTO operator_preferences (key, value) VALUES ('default.cooldown_seconds', '3600');
INSERT OR IGNORE INTO operator_preferences (key, value) VALUES ('default.max_replies_per_day', '5');
`,
};