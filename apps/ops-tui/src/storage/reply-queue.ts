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
    `INSERT INTO reply_queue_v2 (id, rule_id, alert_id, target_type, target_id, generated_reply, source_context)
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
  return db.prepare('SELECT * FROM reply_queue_v2 WHERE id = ?').get(id) as ReplyQueueRow | undefined;
}

// Valid status transitions
function getValidTransitions(from: ReplyQueueRow['status']): ReplyQueueRow['status'][] {
  const transitions: Record<ReplyQueueRow['status'], ReplyQueueRow['status'][]> = {
    'draft': ['pending', 'rejected'],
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
    `UPDATE reply_queue_v2 SET status = ?, sent_at = ? WHERE id = ?`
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
  let sql = 'SELECT * FROM reply_queue_v2 WHERE 1=1';
  const params: any[] = [];

  if (filter.status) {
    sql += ' AND status = ?';
    params.push(filter.status);
  }
  if (filter.rule_id) {
    sql += ' AND rule_id = ?';
    params.push(filter.rule_id);
  }
  if (filter.alert_id) {
    sql += ' AND alert_id = ?';
    params.push(filter.alert_id);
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
    'SELECT * FROM reply_audit_log_v2 WHERE reply_id = ? ORDER BY created_at ASC'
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
    'INSERT INTO reply_audit_log_v2 (id, reply_id, action, actor, detail) VALUES (?, ?, ?, ?, ?)'
  );
  stmt.run(id, reply_id, action, actor, detail ?? null);

  return db.prepare('SELECT * FROM reply_audit_log_v2 WHERE id = ?').get(id) as ReplyAuditLogRow;
}

// Get all audit logs (admin view, paginated)
export function listAuditLogs(limit = 100, offset = 0): ReplyAuditLogRow[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM reply_audit_log_v2 ORDER BY created_at DESC LIMIT ? OFFSET ?'
  ).all(limit, offset) as ReplyAuditLogRow[];
}
