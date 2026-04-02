import { getDb } from './db.js';

// Reply queue row type
export interface ReplyQueueRow {
  id: string;
  rule_id: string;
  alert_id: string;
  target_type: 'group' | 'private';
  target_id: string;
  generated_reply: string;
  source_context: string | null;
  status: 'draft' | 'pending' | 'approved' | 'rejected' | 'sent' | 'failed';
  created_at: string;
  approved_at?: string | null;
  rejected_at?: string | null;
  last_error?: string | null;
  sent_at: string | null;
}

// Audit log row type
export interface ReplyAuditLogRow {
  id: string;
  reply_id: string;
  action: 'generated' | 'approved' | 'rejected' | 'edited' | 'sent' | 'failed';
  actor: 'user' | 'system';
  detail: string | null;
  created_at: string;
}

/**
 * Map reply queue status changes to audit log actions.
 * Only actions defined in ReplyAuditLogRow['action'] are valid:
 * 'generated', 'approved', 'rejected', 'edited', 'sent', 'failed'
 */
function statusToAuditAction(
  from: ReplyQueueRow['status'],
  to: ReplyQueueRow['status'],
): ReplyAuditLogRow['action'] {
  if (to === 'sent') return 'sent';
  if (to === 'failed') return 'failed';
  if (to === 'rejected') return 'rejected';
  if (to === 'approved') return 'approved';
  // 'draft' or 'pending' transitions that don't map to a final audit action
  // are recorded as 'edited' (generic state change)
  return 'edited';
}

// Create a new reply queue item (initial status: draft)
export function createReplyQueue(
  rule_id: string,
  alert_id: string,
  target_type: 'group' | 'private',
  target_id: string,
  generated_reply: string,
  source_context?: string,
): ReplyQueueRow {
  const db = getDb();
  const id = crypto.randomUUID();
  const stmt = db.prepare(
    `INSERT INTO reply_queue (id, rule_id, alert_id, target_type, target_id, generated_reply, source_context)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  stmt.run(id, rule_id, alert_id, target_type, target_id, generated_reply, source_context ?? null);

  // Audit: generated
  addAuditLog(id, 'generated', 'system', `Reply generated for alert ${alert_id}, rule ${rule_id}`);

  return getReplyQueueById(id)!;
}

// Get reply queue item by ID
export function getReplyQueueById(id: string): ReplyQueueRow | undefined {
  const db = getDb();
  return db.prepare('SELECT * FROM reply_queue WHERE id = ?').get(id) as ReplyQueueRow | undefined;
}

// Valid status transitions
function getValidTransitions(from: ReplyQueueRow['status']): ReplyQueueRow['status'][] {
  const transitions: Record<ReplyQueueRow['status'], ReplyQueueRow['status'][]> = {
    'draft': ['pending', 'approved', 'rejected'],
    'pending': ['approved', 'rejected'],
    'approved': ['sent', 'rejected'],
    'rejected': ['pending'],
    'sent': [],
    'failed': ['pending', 'rejected'],
  };
  return transitions[from] || [];
}

// Validate and update reply status
export function updateReplyStatus(
  id: string,
  newStatus: ReplyQueueRow['status'],
): ReplyQueueRow | undefined {
  const db = getDb();
  const now = new Date().toISOString();

  const current = getReplyQueueById(id);
  if (!current) return undefined;

  const validTransitions = getValidTransitions(current.status);
  if (!validTransitions.includes(newStatus)) {
    throw new Error(`Invalid status transition: ${current.status} -> ${newStatus}`);
  }

  const stmt = db.prepare(
    `UPDATE reply_queue SET status = ?, sent_at = ? WHERE id = ?`
  );
  stmt.run(newStatus, newStatus === 'sent' ? now : null, id);

  // Record audit log with correct action mapping
  const auditAction = statusToAuditAction(current.status, newStatus);
  addAuditLog(id, auditAction, 'user', `Status changed from ${current.status} to ${newStatus}`);

  return getReplyQueueById(id);
}

// Reply queue filter options
export interface ReplyQueueFilter {
  status?: ReplyQueueRow['status'];
  rule_id?: string;
  alert_id?: string;
  target_type?: 'group' | 'private';
  target_id?: string;
  limit?: number;
  offset?: number;
}

// List reply queue with optional filters
export function listReplyQueue(filter: ReplyQueueFilter = {}): ReplyQueueRow[] {
  const db = getDb();
  let sql = 'SELECT * FROM reply_queue WHERE 1=1';
  const params: any[] = [];

  if (filter.status) {
    sql += ' AND status = ?';
    params.push(filter.status);
  }
  if (filter.rule_id) {
    sql += ' AND CAST(rule_id AS TEXT) = ?';
    params.push(String(filter.rule_id));
  }
  if (filter.alert_id) {
    sql += ' AND CAST(alert_id AS TEXT) = ?';
    params.push(String(filter.alert_id));
  }
  if (filter.target_type) {
    sql += ' AND target_type = ?';
    params.push(filter.target_type);
  }
  if (filter.target_id) {
    sql += ' AND target_id = ?';
    params.push(filter.target_id);
  }

  sql += ' ORDER BY created_at DESC';
  sql += ` LIMIT ${filter.limit ?? 50} OFFSET ${filter.offset ?? 0}`;

  return db.prepare(sql).all(...params) as ReplyQueueRow[];
}

// Get audit history for a specific reply
export function getAuditHistory(reply_id: string): ReplyAuditLogRow[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM reply_audit_log WHERE reply_id = ? ORDER BY created_at ASC'
  ).all(reply_id) as ReplyAuditLogRow[];
}

// Add an audit log entry
export function addAuditLog(
  reply_id: string,
  action: ReplyAuditLogRow['action'],
  actor: ReplyAuditLogRow['actor'],
  detail?: string,
): ReplyAuditLogRow {
  const db = getDb();
  const id = crypto.randomUUID();
  const stmt = db.prepare(
    'INSERT INTO reply_audit_log (id, reply_id, action, actor, detail) VALUES (?, ?, ?, ?, ?)'
  );
  stmt.run(id, reply_id, action, actor, detail ?? null);

  return db.prepare('SELECT * FROM reply_audit_log WHERE id = ?').get(id) as ReplyAuditLogRow;
}

// Get all audit logs (admin view, paginated)
export function listAuditLogs(limit = 100, offset = 0): ReplyAuditLogRow[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM reply_audit_log ORDER BY created_at DESC LIMIT ? OFFSET ?'
  ).all(limit, offset) as ReplyAuditLogRow[];
}

// ─── Safety-Gate Integrated Approve ─────────────────────────────────────

import {
  evaluateSafetyGates,
  recordCooldownSend,
  getTargetCooldownStatus,
  getReplyMode,
  type SafetyEvaluation,
} from './safety-gate.js';

/**
 * Approve a reply candidate with full safety gate evaluation.
 * Returns the safety evaluation result. Approval is always recorded
 * regardless of gate result — gates control send, not approval.
 */
export function approveReply(replyId: string): {
  row: ReplyQueueRow | undefined;
  safetyEval: SafetyEvaluation;
} {
  const db = getDb();
  const current = getReplyQueueById(replyId);
  if (!current) {
    throw new Error(`Reply queue item not found: ${replyId}`);
  }

  // Update status to approved
  const validTransitions = getValidTransitions(current.status);
  if (!validTransitions.includes('approved')) {
    throw new Error(`Cannot approve: invalid transition from ${current.status}`);
  }

  db.prepare(`UPDATE reply_queue SET status = 'approved', approved_at = datetime('now'), rejected_at = NULL, last_error = NULL WHERE id = ?`).run(replyId);
  addAuditLog(replyId, 'approved', 'user', `Reply approved (status: ${current.status} → approved)`);

  // Evaluate safety gates (always, for audit trail)
  const safetyEval = evaluateSafetyGates(
    current.target_type,
    current.target_id,
    null,
    replyId,
    current.generated_reply,
  );

  return {
    row: getReplyQueueById(replyId),
    safetyEval,
  };
}

/**
 * Send a reply after gates are verified.
 * Only succeeds if ALL safety gates pass and gates have been evaluated.
 * Records cooldown after successful send.
 */
export function sendReply(replyId: string): {
  row: ReplyQueueRow | undefined;
  safetyEval: SafetyEvaluation;
  gateCheckId: string; // unique id of this gate check for audit
} {
  const db = getDb();
  const current = getReplyQueueById(replyId);
  if (!current) {
    throw new Error(`Reply queue item not found: ${replyId}`);
  }

  if (current.status !== 'approved') {
    throw new Error(`Cannot send: reply status is '${current.status}', must be 'approved' first`);
  }

  // Evaluate ALL safety gates before sending
  const safetyEval = evaluateSafetyGates(
    current.target_type,
    current.target_id,
    null,
    replyId,
    current.generated_reply,
  );

  const gateCheckId = crypto.randomUUID();

  if (!safetyEval.allowed) {
    // Block send at runtime, but keep the item in approved state so operators
    // can retry after cooldown expiry or after policy changes.
    const failedGates = safetyEval.gates.filter(g => !g.passed);
    const reasons = failedGates.map(g => `${g.name}: ${g.reason}`).join('; ');
    db.prepare(`UPDATE reply_queue SET status = 'failed', last_error = ? WHERE id = ?`).run(reasons, replyId);
    addAuditLog(replyId, 'failed', 'system', `Send blocked by safety gates: ${reasons}`);

    return {
      row: getReplyQueueById(replyId),
      safetyEval,
      gateCheckId,
    };
  }

  // All gates passed — execute send
  db.prepare(`UPDATE reply_queue SET status = 'sent', sent_at = datetime('now'), last_error = NULL WHERE id = ?`).run(replyId);
  addAuditLog(replyId, 'sent', 'system', `Reply sent successfully after all safety gates passed`);

  // Record cooldown for this target
  const wlTargetType = current.target_type === 'private' ? 'contact' : current.target_type;
  recordCooldownSend(
    wlTargetType,
    current.target_id,
    replyId,
  );

  return {
    row: getReplyQueueById(replyId),
    safetyEval,
    gateCheckId,
  };
}

// Edit the generated reply text for a queue item
export function editReplyText(
  replyId: string,
  newText: string,
): ReplyQueueRow | undefined {
  const db = getDb();
  const current = getReplyQueueById(replyId);
  if (!current) return undefined;

  // Only allow editing drafts, pending, or approved items (not sent/rejected)
  if (current.status === 'sent' || current.status === 'rejected') {
    throw new Error(`Cannot edit reply: status is '${current.status}'`);
  }

  db.prepare(`UPDATE reply_queue SET generated_reply = ?, last_error = NULL WHERE id = ?`).run(newText, replyId);
  addAuditLog(replyId, 'edited', 'user', `Reply text edited (was ${current.generated_reply.length} chars, now ${newText.length} chars)`);

  return getReplyQueueById(replyId);
}

/** Reject a reply with an optional reason */
export function rejectReply(replyId: string, reason?: string): ReplyQueueRow | undefined {
  const db = getDb();
  const current = getReplyQueueById(replyId);
  if (!current) return undefined;

  const validTransitions = getValidTransitions(current.status);
  if (!validTransitions.includes('rejected')) {
    throw new Error(`Cannot reject: invalid transition from ${current.status}`);
  }

  db.prepare(`UPDATE reply_queue SET status = 'rejected', rejected_at = datetime('now') WHERE id = ?`).run(replyId);
  addAuditLog(replyId, 'rejected', 'user', `Reply rejected${reason ? `: ${reason}` : ''}`);

  return getReplyQueueById(replyId);
}

/** Get safety evaluation and cooldown info for a reply (without executing) */
export function getReplySafetyInfo(replyId: string): {
  reply: ReplyQueueRow | undefined;
  safetyEval: SafetyEvaluation;
} {
  const reply = getReplyQueueById(replyId);
  if (!reply) {
    return {
      reply: undefined,
      safetyEval: {
        allowed: false,
        gates: [],
        replyMode: getReplyMode(),
        cooldownInfo: null,
      },
    };
  }

  return {
    reply,
    safetyEval: evaluateSafetyGates(
      reply.target_type,
      reply.target_id,
      null,
      reply.id,
      reply.generated_reply,
      { persistLog: false },
    ),
  };
}

/**
 * Enriched queue item that includes resolved rule name and alert content.
 * Used by the TUI to display full context.
 */
export interface EnrichedReplyQueueItem extends ReplyQueueRow {
  /** Display name for the rule that triggered this reply (e.g. "keyword:price" or "sender_match:Boss") */
  rule_display_name: string;
  /** Severity of the originating alert */
  alert_severity: string | null;
  /** Sender name from the original alert */
  alert_sender_name: string | null;
  /** Source type of the originating alert (group/private/moments) */
  alert_source_type: string | null;
  /** Source name of the originating alert */
  alert_source_name?: string | null;
  /** Original alert content preview */
  alert_content?: string | null;
}

/** List reply queue items enriched with rule and alert information */
export function listEnrichedReplyQueue(filter: ReplyQueueFilter & { status?: ReplyQueueRow['status'] | 'draft+pending' } = {}): EnrichedReplyQueueItem[] {
  const db = getDb();
  const monitorRuleColumns = new Set(
    (db.pragma('table_info(monitor_rules)') as Array<{ name: string }>).map((col) => col.name),
  );
  const alertColumns = new Set(
    (db.pragma('table_info(alerts)') as Array<{ name: string }>).map((col) => col.name),
  );

  const ruleNameExpr = 'NULL AS rule_name';
  const ruleTypeExpr = monitorRuleColumns.has('type') ? 'mr.type AS rule_type' : 'NULL AS rule_type';
  const ruleConfigExpr = monitorRuleColumns.has('config') ? 'mr.config AS rule_config' : 'NULL AS rule_config';
  const ruleEnabledExpr = monitorRuleColumns.has('enabled') ? 'mr.enabled AS rule_enabled' : 'NULL AS rule_enabled';

  const alertSeverityExpr = alertColumns.has('severity') ? 'a.severity AS alert_severity' : 'NULL AS alert_severity';
  const alertSenderNameExpr = alertColumns.has('sender_name') ? 'a.sender_name AS alert_sender_name' : 'NULL AS alert_sender_name';
  const alertSourceTypeExpr = alertColumns.has('source_type') ? 'a.source_type AS alert_source_type' : 'NULL AS alert_source_type';
  const alertContentExpr = alertColumns.has('content') ? 'a.content AS alert_content' : 'NULL AS alert_content';
  const alertSourceNameExpr = alertColumns.has('source_name') ? 'a.source_name AS alert_source_name' : 'NULL AS alert_source_name';

  let sql = `
    SELECT
      rq.id, rq.rule_id, rq.alert_id, rq.target_type, rq.target_id,
      rq.generated_reply, rq.source_context, rq.status, rq.created_at, rq.sent_at,
      ${ruleNameExpr}, ${ruleTypeExpr}, ${ruleConfigExpr}, ${ruleEnabledExpr},
      ${alertSeverityExpr}, ${alertSenderNameExpr}, ${alertSourceTypeExpr}, ${alertContentExpr}, ${alertSourceNameExpr}
    FROM reply_queue rq
     LEFT JOIN monitor_rules mr ON CAST(rq.rule_id AS TEXT) = CAST(mr.id AS TEXT)
    LEFT JOIN alerts a ON rq.alert_id = a.id
    WHERE 1=1
  `;
  const params: any[] = [];

  if (filter.status) {
    // Check for special combined status by string comparison
    const statusStr = String(filter.status);
    if (statusStr === 'draft+pending') {
      sql += " AND rq.status IN ('draft', 'pending')";
    } else {
      sql += ' AND rq.status = ?';
      params.push(filter.status);
    }
  }
  if (filter.rule_id) {
    sql += ' AND CAST(rq.rule_id AS TEXT) = ?';
    params.push(String(filter.rule_id));
  }
  if (filter.target_type) {
    sql += ' AND rq.target_type = ?';
    params.push(filter.target_type);
  }
  if (filter.target_id) {
    sql += ' AND rq.target_id = ?';
    params.push(filter.target_id);
  }

  sql += ' ORDER BY rq.created_at DESC';
  sql += ` LIMIT ${filter.limit ?? 200} OFFSET ${filter.offset ?? 0}`;

  const rows = db.prepare(sql).all(...params) as Array<{
    id: string;
    rule_id: string;
    alert_id: string;
    target_type: 'group' | 'private';
    target_id: string;
    generated_reply: string;
    source_context: string | null;
    status: 'draft' | 'pending' | 'approved' | 'rejected' | 'sent' | 'failed';
    created_at: string;
    sent_at: string | null;
    rule_name: string | null;
    rule_type: string | null;
    rule_config: string | null;
    rule_enabled: number | null;
    alert_severity: string | null;
    alert_sender_name: string | null;
    alert_source_type: string | null;
    alert_content: string | null;
    alert_source_name: string | null;
  }>;

  return rows.map((row): EnrichedReplyQueueItem => {
    // Build display name from rule metadata
    let ruleDisplayName = row.rule_name ?? '';
    const ruleType = row.rule_type;
    if (!ruleDisplayName && ruleType) {
      // Fallback: derive from rule type and config
      try {
        const config = row.rule_config ? JSON.parse(row.rule_config) as Record<string, unknown> : {} as Record<string, unknown>;
        if (ruleType === 'keyword_match' && Array.isArray((config as any).keywords)) {
          ruleDisplayName = `keyword:${(config as any).keywords.slice(0, 2).join(',')}`;
        } else if (ruleType === 'sender_match' && Array.isArray((config as any).senders)) {
          ruleDisplayName = `sender:${(config as any).senders.slice(0, 2).join(',')}`;
        } else if (ruleType === 'group_match' && Array.isArray((config as any).group_ids)) {
          ruleDisplayName = `group:${(config as any).group_ids.slice(0, 2).join(',')}`;
        } else {
          ruleDisplayName = ruleType;
        }
      } catch {
        ruleDisplayName = ruleType;
      }
    }
    if (!ruleDisplayName) {
      ruleDisplayName = `rule:${String(row.rule_id ?? '??')}`;
    }

    return {
      id: row.id,
      rule_id: row.rule_id,
      alert_id: row.alert_id,
      target_type: row.target_type,
      target_id: row.target_id,
      generated_reply: row.generated_reply,
      source_context: row.source_context,
      status: row.status,
      created_at: row.created_at,
      sent_at: row.sent_at,
      rule_display_name: ruleDisplayName,
      alert_severity: row.alert_severity,
      alert_sender_name: row.alert_sender_name,
      alert_source_type: row.alert_source_type,
      alert_source_name: row.alert_source_name,
      alert_content: row.alert_content,
    };
  });
}