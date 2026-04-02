import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-workflow-live-'));
process.env.HOME = testHome;
process.env.WECHAT_TOOLKIT_METADATA_DB = path.join(testHome, '.wechat-toolkit', 'metadata.db');

const { getDb, closeDb, dbPath } = await import('../storage/db.js');
const {
  listActiveAlerts,
  ackAlerts,
  dismissAlerts,
  countUnresolvedAlerts,
  countAlertsBySeverity,
} = await import('../storage/alerts.js');
const {
  createReplyQueue,
  approveReply,
  sendReply,
  rejectReply,
  getReplyQueueById,
  listEnrichedReplyQueue,
  getAuditHistory,
} = await import('../storage/reply-queue.js');
const {
  addToWhitelist,
  getSafetyGateLog,
  getReplyMode,
} = await import('../storage/safety-gate.js');

const RULE_IDS = [9201, 9202, 9203] as const;
const ALERT_IDS = [92001, 92002, 92003, 92004] as const;

function seedWorkflowData() {
  const db = getDb();

  db.prepare('DELETE FROM safety_gate_log').run();
  db.prepare('DELETE FROM reply_audit_log').run();
  db.prepare('DELETE FROM reply_queue').run();
  db.prepare('DELETE FROM alerts').run();
  db.prepare('DELETE FROM monitor_rules').run();
  db.prepare('DELETE FROM target_whitelist').run();
  db.prepare('DELETE FROM send_cooldown').run();

  db.prepare(
    `INSERT INTO monitor_rules (id, type, config, enabled, match_count)
     VALUES (?, ?, ?, 1, 0)`,
  ).run(RULE_IDS[0], 'keyword_match', JSON.stringify({ keywords: ['urgent'], severity: 'high' }));
  db.prepare(
    `INSERT INTO monitor_rules (id, type, config, enabled, match_count)
     VALUES (?, ?, ?, 1, 0)`,
  ).run(RULE_IDS[1], 'sender_match', JSON.stringify({ senders: ['vip-user'], severity: 'critical' }));
  db.prepare(
    `INSERT INTO monitor_rules (id, type, config, enabled, match_count)
     VALUES (?, ?, ?, 1, 0)`,
  ).run(RULE_IDS[2], 'group_match', JSON.stringify({ group_ids: ['room-gamma'], severity: 'medium' }));

  const insertAlert = db.prepare(
    `INSERT INTO alerts (
       id, rule_id, alert_type, severity, source_type, source_id, source_name,
       content, sender_id, sender_name, msg_create_time, dedupe_key, status,
       created_at, is_read, is_resolved, resolved_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertAlert.run(ALERT_IDS[0], RULE_IDS[0], 'keyword_match', 'high', 'group', 'room-alpha', 'Alpha Room', 'urgent pricing issue', 'wxid-a', 'Alice', '2026-04-02 10:00:00', 'op-dk-1', 'new', '2026-04-02 10:01:00', 0, 0, null);
  insertAlert.run(ALERT_IDS[1], RULE_IDS[1], 'sender_match', 'critical', 'private', 'vip-user', 'VIP DM', 'founder escalation needs reply', 'wxid-b', 'Boss', '2026-04-02 10:02:00', 'op-dk-2', 'acked', '2026-04-02 10:03:00', 1, 0, null);
  insertAlert.run(ALERT_IDS[2], RULE_IDS[2], 'group_match', 'medium', 'moments', 'moments-1', 'Moments Feed', 'brand mention on moments', 'wxid-c', 'Carol', '2026-04-02 10:04:00', 'op-dk-3', 'new', '2026-04-02 10:05:00', 0, 0, null);
  insertAlert.run(ALERT_IDS[3], RULE_IDS[0], 'keyword_match', 'critical', 'group', 'room-archive', 'Archive Room', 'already dismissed duplicate', 'wxid-d', 'Dora', '2026-04-02 10:06:00', 'op-dk-dismissed', 'dismissed', '2026-04-02 10:07:00', 1, 1, '2026-04-02 10:08:00');
}

function runVerification() {
  seedWorkflowData();

  const severityView = listActiveAlerts({ limit: 20 });
  assert.equal(severityView.length, 3);
  assert.deepEqual(severityView.map((a) => a.id), [ALERT_IDS[1], ALERT_IDS[0], ALERT_IDS[2]]);

  const sourceView = listActiveAlerts({ sort_by: 'source', limit: 20 });
  assert.deepEqual(sourceView.map((a) => a.id), [ALERT_IDS[0], ALERT_IDS[1], ALERT_IDS[2]]);

  const ruleView = listActiveAlerts({ sort_by: 'rule', limit: 20 });
  assert.deepEqual(ruleView.map((a) => a.id), [ALERT_IDS[2], ALERT_IDS[0], ALERT_IDS[1]]);

  const urgencyOnly = listActiveAlerts({ severity: 'critical', limit: 20 });
  assert.deepEqual(urgencyOnly.map((a) => a.id), [ALERT_IDS[1]]);

  const sourceOnly = listActiveAlerts({ source_type: 'private', limit: 20 });
  assert.deepEqual(sourceOnly.map((a) => a.id), [ALERT_IDS[1]]);

  const ruleOnly = listActiveAlerts({ alert_type: 'group_match', limit: 20 });
  assert.deepEqual(ruleOnly.map((a) => a.id), [ALERT_IDS[2]]);

  const bulkAck = ackAlerts({ status: 'new' });
  assert.equal(bulkAck, 2);
  const ackedAfterBulk = listActiveAlerts({ status: 'acked', sort_by: 'newest', limit: 20 });
  assert.equal(ackedAfterBulk.length, 3);

  const bulkDismiss = dismissAlerts({ source_type: 'group', status: 'active' });
  assert.equal(bulkDismiss, 1);
  const remainingActive = listActiveAlerts({ status: 'active', limit: 20 });
  assert.deepEqual(remainingActive.map((a) => a.id), [ALERT_IDS[1], ALERT_IDS[2]]);

  addToWhitelist('contact', 'vip-user', 'VIP DM', { cooldownSeconds: 0 });
  const reply = createReplyQueue(
    String(RULE_IDS[1]),
    String(ALERT_IDS[1]),
    'private',
    'vip-user',
    'Thanks, we are handling this escalation now.',
    'Operator workflow live verification context',
  );
  assert.equal(reply.status, 'draft');

  const enriched = listEnrichedReplyQueue({ rule_id: String(RULE_IDS[1]) });
  assert.ok(enriched.some((row) => row.id === reply.id && row.alert_source_type === 'private'));

  const approved = approveReply(reply.id);
  assert.equal(approved.row?.status, 'approved');
  assert.equal(approved.safetyEval.allowed, true);
  assert.equal(getReplyMode(), 'review');

  const sent = sendReply(reply.id);
  assert.equal(sent.row?.status, 'sent');
  assert.equal(sent.safetyEval.allowed, true);

  const rejected = createReplyQueue(
    String(RULE_IDS[2]),
    String(ALERT_IDS[2]),
    'group',
    'room-gamma',
    'This reply is intentionally rejected by the operator.',
    'Reject path verification context',
  );
  const rejectedAfterAction = rejectReply(rejected.id, 'operator rejected during broad workflow verification');
  assert.equal(rejectedAfterAction?.status, 'rejected');

  const sentAudit = getAuditHistory(reply.id).map((row) => row.action);
  assert.deepEqual(sentAudit, ['generated', 'approved', 'sent']);

  const rejectedAudit = getAuditHistory(rejected.id).map((row) => row.action);
  assert.deepEqual(rejectedAudit, ['generated', 'rejected']);

  const safetyLog = getSafetyGateLog(reply.id);
  assert.ok(safetyLog.length >= 10, 'approve + send should persist full safety gate trail');

  const unresolvedCount = countUnresolvedAlerts();
  const severityBadge = countAlertsBySeverity();

  assert.equal(unresolvedCount, 2);
  assert.equal(severityBadge.critical, 1);
  assert.equal(severityBadge.medium, 1);

  return {
    dbPath,
    inbox: {
      severityOrder: severityView.map((a) => a.id),
      sourceOrder: sourceView.map((a) => a.id),
      ruleOrder: ruleView.map((a) => a.id),
      remainingActive: remainingActive.map((a) => a.id),
      unresolvedCount,
      severityBadge,
    },
    replyWorkflow: {
      replyId: reply.id,
      rejectedReplyId: rejected.id,
      sentStatus: getReplyQueueById(reply.id)?.status,
      rejectedStatus: getReplyQueueById(rejected.id)?.status,
      sentAudit,
      rejectedAudit,
      safetyGateCount: safetyLog.length,
    },
  };
}

try {
  const result = runVerification();
  console.log(JSON.stringify({ ok: true, result }, null, 2));
} finally {
  closeDb();
  fs.rmSync(testHome, { recursive: true, force: true });
}
