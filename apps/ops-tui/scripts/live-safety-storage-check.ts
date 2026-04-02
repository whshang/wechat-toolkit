import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'live-safety-storage-'));
process.env.HOME = tempHome;
process.env.WECHAT_TOOLKIT_METADATA_DB = path.join(tempHome, '.wechat-toolkit', 'metadata.db');

const { metadataDbPath } = await import('../src/lib/paths.js');
const { closeDb, dbPath, getDb } = await import('../src/storage/db.js');
const {
  addToStoplist,
  addToWhitelist,
  getSafetyGateLog,
  getTargetCooldownStatus,
  listStoplist,
  listWhitelist,
  recordCooldownSend,
  removeFromStoplist,
  removeFromWhitelist,
} = await import('../src/storage/safety-gate.js');
const {
  approveReply,
  createReplyQueue,
  getAuditHistory,
  getReplyQueueById,
  sendReply,
} = await import('../src/storage/reply-queue.js');

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function logStep(message: string): void {
  console.log(`\n== ${message}`);
}

function hashCode(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) - hash) + input.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

const runId = `live-safety-${new Date().toISOString().replace(/[:.TZ-]/g, '').slice(0, 14)}`;
const whitelistTargetId = `${runId}-wl`;
const cooldownTargetId = `${runId}-cd`;
const stoplistTargetId = `${runId}-sl`;

const createdReplyIds: string[] = [];

function snapshotCounts(db: Database.Database): Record<string, number> {
  const tables = [
    'target_whitelist',
    'target_stoplist',
    'send_cooldown',
    'reply_queue',
    'reply_audit_log',
    'safety_gate_log',
  ] as const;

  return Object.fromEntries(
    tables.map((table) => {
      const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
      return [table, row.cnt];
    }),
  );
}

function ruleNumericId(label: string): number {
  return Math.abs(hashCode(`${runId}-rule-${label}`));
}

function insertRuleAndAlert(
  targetType: 'group' | 'private',
  targetId: string,
  label: string,
): { ruleId: string; alertId: string } {
  const db = getDb();
  const numericRuleId = ruleNumericId(label);
  const ruleId = String(numericRuleId);

  db.prepare(
    `INSERT INTO monitor_rules (id, type, config, enabled, match_count)
     VALUES (?, ?, ?, 1, 0)`,
  ).run(numericRuleId, 'keyword_match', JSON.stringify({ keywords: [label, runId] }));

  const alertInsert = db.prepare(
    `INSERT INTO alerts (rule_id, alert_type, severity, source_type, source_id, source_name, content, status, is_read, is_resolved)
     VALUES (?, ?, 'medium', ?, ?, ?, ?, 'new', 0, 0)`,
  ).run(numericRuleId, 'keyword_match', targetType, targetId, `Source ${label}`, `content for ${label}`);

  const alertId = String(alertInsert.lastInsertRowid);
  return { ruleId, alertId };
}

function cleanup(): void {
  const db = getDb();
  for (const replyId of createdReplyIds) {
    db.prepare('DELETE FROM safety_gate_log WHERE reply_id = ?').run(replyId);
    db.prepare('DELETE FROM reply_audit_log WHERE reply_id = ?').run(replyId);
    db.prepare('DELETE FROM send_cooldown WHERE last_reply_id = ?').run(replyId);
    db.prepare('DELETE FROM reply_queue WHERE id = ?').run(replyId);
  }

  db.prepare('DELETE FROM send_cooldown WHERE target_id IN (?, ?, ?)').run(
    whitelistTargetId,
    cooldownTargetId,
    stoplistTargetId,
  );
  db.prepare('DELETE FROM alerts WHERE source_id IN (?, ?, ?)').run(
    whitelistTargetId,
    cooldownTargetId,
    stoplistTargetId,
  );
  db.prepare('DELETE FROM monitor_rules WHERE id IN (?, ?, ?)').run(
    ruleNumericId('whitelist'),
    ruleNumericId('cooldown'),
    ruleNumericId('stoplist'),
  );
  removeFromWhitelist('contact', whitelistTargetId);
  removeFromWhitelist('contact', cooldownTargetId);
  removeFromWhitelist('contact', stoplistTargetId);
  removeFromStoplist('contact', whitelistTargetId);
  removeFromStoplist('contact', cooldownTargetId);
  removeFromStoplist('contact', stoplistTargetId);
}

logStep('environment');
console.log(`opsDb=${dbPath}`);
console.log(`metadataDb=${metadataDbPath()}`);
console.log(`runId=${runId}`);

const db = getDb();
const baseline = snapshotCounts(db);
console.log('baseline=', baseline);

try {
  cleanup();

  logStep('whitelist write/read + successful send path');
  addToWhitelist('contact', whitelistTargetId, 'Live Safety Whitelist', { cooldownSeconds: 0 });
  const whitelistRows = listWhitelist().filter((row) => row.target_id === whitelistTargetId);
  assert(whitelistRows.length === 1, 'whitelist entry should be readable after insert');
  assert(whitelistRows[0]?.cooldown_seconds === 0, 'whitelist cooldown should round-trip as 0');

  const wlSeed = insertRuleAndAlert('private', whitelistTargetId, 'whitelist');
  const whitelistReply = createReplyQueue(
    wlSeed.ruleId,
    wlSeed.alertId,
    'private',
    whitelistTargetId,
    'safe live whitelist reply',
    'live context',
  );
  createdReplyIds.push(whitelistReply.id);

  const whitelistApproval = approveReply(whitelistReply.id);
  assert(whitelistApproval.safetyEval.allowed === true, 'whitelisted reply should pass approval-time safety evaluation');
  const whitelistSend = sendReply(whitelistReply.id);
  assert(whitelistSend.safetyEval.allowed === true, 'whitelisted reply should send successfully');
  assert(getReplyQueueById(whitelistReply.id)?.status === 'sent', 'reply status should become sent');

  const whitelistCooldown = getTargetCooldownStatus('contact', whitelistTargetId);
  assert(whitelistCooldown.isOnCooldown === false, 'cooldownSeconds=0 should not leave target on cooldown');

  const whitelistAudit = getAuditHistory(whitelistReply.id);
  assert(whitelistAudit.some((row) => row.action === 'approved'), 'approved audit log should exist');
  assert(whitelistAudit.some((row) => row.action === 'sent'), 'sent audit log should exist');

  const whitelistGateLog = getSafetyGateLog(whitelistReply.id);
  assert(whitelistGateLog.length >= 10, 'approval + send should persist safety gate logs twice');
  assert(whitelistGateLog.some((row) => row.gate_name === 'whitelist' && row.result === 'pass'), 'whitelist gate pass should be logged');

  logStep('cooldown write/read + blocked send path');
  addToWhitelist('contact', cooldownTargetId, 'Live Safety Cooldown', { cooldownSeconds: 3600 });
  recordCooldownSend('contact', cooldownTargetId, `${runId}-preexisting-cooldown`);
  const cooldownStatus = getTargetCooldownStatus('contact', cooldownTargetId);
  assert(cooldownStatus.isOnCooldown === true, 'cooldown should be readable immediately after recordCooldownSend');
  assert(cooldownStatus.remainingSeconds > 0, 'cooldown remainingSeconds should be positive');

  const cooldownSeed = insertRuleAndAlert('private', cooldownTargetId, 'cooldown');
  const cooldownReply = createReplyQueue(
    cooldownSeed.ruleId,
    cooldownSeed.alertId,
    'private',
    cooldownTargetId,
    'safe live cooldown reply',
    'live context',
  );
  createdReplyIds.push(cooldownReply.id);

  approveReply(cooldownReply.id);
  const cooldownSend = sendReply(cooldownReply.id);
  assert(cooldownSend.safetyEval.allowed === false, 'send should be blocked while target is on cooldown');
  assert(cooldownSend.safetyEval.gates.some((gate) => gate.name === 'cooldown' && gate.passed === false), 'cooldown gate should fail');
  assert(getReplyQueueById(cooldownReply.id)?.status === 'failed', 'blocked send should mark reply as failed for auditability');

  const cooldownAudit = getAuditHistory(cooldownReply.id);
  assert(cooldownAudit.some((row) => row.action === 'failed'), 'blocked send should create failed audit log');

  logStep('stoplist write/read + blocked send path');
  addToWhitelist('contact', stoplistTargetId, 'Live Safety Stoplist WL', { cooldownSeconds: 0 });
  addToStoplist('contact', stoplistTargetId, 'Live Safety Stoplist', 'runtime-check');
  const stoplistRows = listStoplist().filter((row) => row.target_id === stoplistTargetId);
  assert(stoplistRows.length === 1, 'stoplist entry should be readable after insert');
  assert(stoplistRows[0]?.reason === 'runtime-check', 'stoplist reason should round-trip');

  const stoplistSeed = insertRuleAndAlert('private', stoplistTargetId, 'stoplist');
  const stoplistReply = createReplyQueue(
    stoplistSeed.ruleId,
    stoplistSeed.alertId,
    'private',
    stoplistTargetId,
    'safe live stoplist reply',
    'live context',
  );
  createdReplyIds.push(stoplistReply.id);

  approveReply(stoplistReply.id);
  const stoplistSend = sendReply(stoplistReply.id);
  assert(stoplistSend.safetyEval.allowed === false, 'stoplisted target should block send');
  assert(stoplistSend.safetyEval.gates.some((gate) => gate.name === 'stoplist' && gate.passed === false), 'stoplist gate should fail');
  assert(getReplyQueueById(stoplistReply.id)?.status === 'failed', 'stoplist-blocked reply should mark reply as failed');

  const finalSnapshot = snapshotCounts(db);
  console.log('final-before-cleanup=', finalSnapshot);
  console.log(`OK live-safety-storage-check opsDb=${path.resolve(dbPath)} runId=${runId}`);
} finally {
  cleanup();
  closeDb();
  fs.rmSync(tempHome, { recursive: true, force: true });
}