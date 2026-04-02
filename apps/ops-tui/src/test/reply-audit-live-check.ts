import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-audit-live-'));
process.env.HOME = testHome;
process.env.WECHAT_TOOLKIT_METADATA_DB = path.join(testHome, '.wechat-toolkit', 'metadata.db');

const { getDb, closeDb, dbPath } = await import('../storage/db.js');
const {
  createReplyQueue,
  getReplyQueueById,
  listReplyQueue,
  listEnrichedReplyQueue,
  getAuditHistory,
  listAuditLogs,
  editReplyText,
  approveReply,
  sendReply,
  rejectReply,
} = await import('../storage/reply-queue.js');
const {
  addToWhitelist,
  removeFromWhitelist,
  getSafetyGateLog,
} = await import('../storage/safety-gate.js');

type VerificationResult = {
  replyId: string;
  rejectReplyId: string;
  createdStatus: string;
  sentStatus: string;
  rejectedStatus: string;
  auditActions: string[];
  rejectAuditActions: string[];
  safetyGateCount: number;
  dbPath: string;
};

const RULE_ID = 910100;
const ALERT_ID_SEND = 910001;
const ALERT_ID_REJECT = 910002;
const TARGET_ID_SEND = 'live-verify-contact-send';
const TARGET_ID_REJECT = 'live-verify-contact-reject';

function cleanupPreviousArtifacts() {
  const db = getDb();

  db.prepare('DELETE FROM safety_gate_log WHERE reply_id IN (SELECT id FROM reply_queue WHERE rule_id = ?)').run(String(RULE_ID));
  db.prepare('DELETE FROM reply_audit_log WHERE reply_id IN (SELECT id FROM reply_queue WHERE rule_id = ?)').run(String(RULE_ID));
  db.prepare('DELETE FROM reply_queue WHERE rule_id = ?').run(String(RULE_ID));
  db.prepare('DELETE FROM alerts WHERE id IN (?, ?)').run(ALERT_ID_SEND, ALERT_ID_REJECT);
  db.prepare('DELETE FROM monitor_rules WHERE id = ?').run(RULE_ID);
  db.prepare('DELETE FROM send_cooldown WHERE target_id IN (?, ?)').run(TARGET_ID_SEND, TARGET_ID_REJECT);

  removeFromWhitelist('contact', TARGET_ID_SEND);
  removeFromWhitelist('contact', TARGET_ID_REJECT);
}

function seedRuleAndAlerts() {
  const db = getDb();

  db.prepare(
    `INSERT INTO monitor_rules (id, type, config, enabled, match_count)
     VALUES (?, ?, ?, 1, 0)`
  ).run(RULE_ID, 'keyword_match', JSON.stringify({ keywords: ['runtime-proof'] }));

  db.prepare(
    `INSERT INTO alerts (
       id, rule_id, alert_type, severity, source_type, source_id, source_name,
       content, sender_id, sender_name, msg_create_time, is_read, is_resolved, status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 0, 0, 'new')`
  ).run(
    ALERT_ID_SEND,
    RULE_ID,
    'keyword_match',
    'medium',
    'private',
    TARGET_ID_SEND,
    'Live Verify Contact Send',
    'runtime proof send path',
    'sender-send',
    'Verifier Sender Send',
  );

  db.prepare(
    `INSERT INTO alerts (
       id, rule_id, alert_type, severity, source_type, source_id, source_name,
       content, sender_id, sender_name, msg_create_time, is_read, is_resolved, status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 0, 0, 'new')`
  ).run(
    ALERT_ID_REJECT,
    RULE_ID,
    'keyword_match',
    'high',
    'private',
    TARGET_ID_REJECT,
    'Live Verify Contact Reject',
    'runtime proof reject path',
    'sender-reject',
    'Verifier Sender Reject',
  );
}

function runVerification(): VerificationResult {
  cleanupPreviousArtifacts();
  seedRuleAndAlerts();

  addToWhitelist('contact', TARGET_ID_SEND, 'Live Verify Contact Send', { cooldownSeconds: 0 });

  const created = createReplyQueue(
    String(RULE_ID),
    String(ALERT_ID_SEND),
    'private',
    TARGET_ID_SEND,
    'Initial generated reply for live runtime verification.',
    'Live runtime context for send path.',
  );
  assert.equal(created.status, 'draft');

  const listed = listReplyQueue({ rule_id: String(RULE_ID) });
  assert.ok(listed.some((item) => item.id === created.id), 'created reply should be listable');

  const enriched = listEnrichedReplyQueue({ rule_id: String(RULE_ID) });
  const enrichedCreated = enriched.find((item) => item.id === created.id);
  assert.ok(enrichedCreated, 'created reply should be enriched-list readable');
  assert.equal(enrichedCreated?.rule_display_name, 'keyword:runtime-proof');
  assert.equal(enrichedCreated?.alert_sender_name, 'Verifier Sender Send');
  assert.equal(enrichedCreated?.alert_source_type, 'private');

  const edited = editReplyText(created.id, 'Edited generated reply for live runtime verification.');
  assert.equal(edited?.generated_reply, 'Edited generated reply for live runtime verification.');

  const approved = approveReply(created.id);
  assert.equal(approved.row?.status, 'approved');
  assert.equal(approved.safetyEval.allowed, true);

  const sent = sendReply(created.id);
  assert.equal(sent.row?.status, 'sent');
  assert.equal(sent.safetyEval.allowed, true);

  const auditHistory = getAuditHistory(created.id);
  const auditActions = auditHistory.map((entry) => entry.action);
  assert.deepEqual(auditActions, ['generated', 'edited', 'approved', 'sent']);

  const allAuditLogs = listAuditLogs(50, 0);
  assert.ok(allAuditLogs.some((entry) => entry.reply_id === created.id && entry.action === 'sent'));

  const safetyGateLog = getSafetyGateLog(created.id);
  assert.ok(safetyGateLog.length >= 10, 'approve + send should each log 5 safety gates');

  const rejected = createReplyQueue(
    String(RULE_ID),
    String(ALERT_ID_REJECT),
    'private',
    TARGET_ID_REJECT,
    'Generated reply that will be rejected.',
    'Live runtime context for reject path.',
  );
  const rejectedAfterAction = rejectReply(rejected.id, 'operator rejected during live verification');
  assert.equal(rejectedAfterAction?.status, 'rejected');

  const rejectAuditHistory = getAuditHistory(rejected.id);
  const rejectAuditActions = rejectAuditHistory.map((entry) => entry.action);
  assert.deepEqual(rejectAuditActions, ['generated', 'rejected']);

  return {
    replyId: created.id,
    rejectReplyId: rejected.id,
    createdStatus: created.status,
    sentStatus: getReplyQueueById(created.id)?.status ?? 'missing',
    rejectedStatus: getReplyQueueById(rejected.id)?.status ?? 'missing',
    auditActions,
    rejectAuditActions,
    safetyGateCount: safetyGateLog.length,
    dbPath,
  };
}

try {
  const result = runVerification();
  console.log(JSON.stringify({ ok: true, result }, null, 2));
} finally {
  closeDb();
  fs.rmSync(testHome, { recursive: true, force: true });
}