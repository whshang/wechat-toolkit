import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dbHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-tui-test-home-'));
process.env.HOME = dbHome;
process.env.WECHAT_TOOLKIT_METADATA_DB = path.join(dbHome, '.wechat-toolkit', 'metadata.db');

const { closeDb, dbPath, getDb } = await import('../storage/db.js');
const {
  addToWhitelist,
  addToStoplist,
  addKeywordStopword,
  getReplyMode,
  recordCooldownSend,
  setReplyMode,
  AUTO_SEND_RUNTIME_ENABLED,
} = await import('../storage/safety-gate.js');
const {
  createReplyQueue,
  approveReply,
  sendReply,
  getReplyQueueById,
  getReplySafetyInfo,
} = await import('../storage/reply-queue.js');

function withDb<T>(fn: (db: import('better-sqlite3').Database) => T): T {
  return fn(getDb());
}

function seedRuleAndAlert(targetType: 'group' | 'private', targetId: string) {
  withDb((db) => {
    db.prepare(
      `INSERT INTO monitor_rules (id, type, config, enabled, match_count)
       VALUES (?, ?, ?, 1, 0)`
    ).run(1, 'keyword_match', JSON.stringify({ keywords: ['ping'] }));

    db.prepare(
      `INSERT INTO alerts (id, rule_id, alert_type, severity, source_type, source_id, source_name, content, status, is_read, is_resolved)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', 0, 0)`
    ).run(1, 1, 'keyword_match', 'medium', targetType, targetId, 'Runtime Source', 'hello');
  });
}

function freshReply(targetType: 'group' | 'private', targetId: string, content: string) {
  return createReplyQueue('1', '1', targetType, targetId, content, 'context');
}

function resetDb() {
  closeDb();
  fs.rmSync(dbPath, { force: true });
  seedRuleAndAlert('private', 'contact-1');
}

test.after(() => {
  closeDb();
  fs.rmSync(dbHome, { recursive: true, force: true });
});

test('reply safety model is enforced in the real reply workflow', async (t) => {
  await t.test('default send mode remains approve-then-send (review)', () => {
    resetDb();
    assert.equal(getReplyMode(), 'review');
    assert.equal(AUTO_SEND_RUNTIME_ENABLED, false);
  });

  await t.test('configured auto mode does not enable automatic sending before runtime proof', () => {
    resetDb();
    addToWhitelist('contact', 'contact-1', 'Contact 1', { cooldownSeconds: 0 });
    setReplyMode('auto');
    assert.equal(getReplyMode(), 'auto');

    const reply = freshReply('private', 'contact-1', 'safe reply');
    const approval = approveReply(reply.id);

    assert.equal(getReplyQueueById(reply.id)?.status, 'approved');
    assert.equal(
      approval.safetyEval.gates.find((g) => g.name === 'mode_check')?.passed,
      false,
    );

    const result = sendReply(reply.id);
    assert.equal(result.safetyEval.allowed, false);
    assert.equal(result.safetyEval.gates.find((g) => g.name === 'mode_check')?.passed, false);
    assert.equal(getReplyQueueById(reply.id)?.status, 'approved');
  });

  await t.test('real reply flow blocks send when target is not whitelisted', () => {
    resetDb();
    const reply = freshReply('private', 'contact-1', 'safe reply');
    approveReply(reply.id);

    const result = sendReply(reply.id);
    assert.equal(result.safetyEval.allowed, false);
    assert.equal(result.safetyEval.gates.find((g) => g.name === 'whitelist')?.passed, false);
    assert.equal(getReplyQueueById(reply.id)?.status, 'failed');
  });

  await t.test('real reply flow blocks send during cooldown and does not auto-send', () => {
    resetDb();
    addToWhitelist('contact', 'contact-1', 'Contact 1', { cooldownSeconds: 3600 });
    const reply = freshReply('private', 'contact-1', 'safe reply');
    approveReply(reply.id);

    recordCooldownSend('contact', 'contact-1', reply.id);
    const result = sendReply(reply.id);

    assert.equal(result.safetyEval.allowed, false);
    assert.equal(result.safetyEval.gates.find((g) => g.name === 'cooldown')?.passed, false);
    assert.equal(getReplyQueueById(reply.id)?.status, 'failed');
  });

  await t.test('real reply flow blocks stoplisted target', () => {
    resetDb();
    addToWhitelist('contact', 'contact-1', 'Contact 1');
    addToStoplist('contact', 'contact-1', 'Contact 1', 'sensitive');
    const reply = freshReply('private', 'contact-1', 'safe reply');
    approveReply(reply.id);

    const result = sendReply(reply.id);
    assert.equal(result.safetyEval.allowed, false);
    assert.equal(result.safetyEval.gates.find((g) => g.name === 'stoplist')?.passed, false);
    assert.equal(getReplyQueueById(reply.id)?.status, 'failed');
  });

  await t.test('real reply flow blocks keyword stoplist content', () => {
    resetDb();
    addToWhitelist('contact', 'contact-1', 'Contact 1');
    addKeywordStopword('forbidden');
    const reply = freshReply('private', 'contact-1', 'this contains forbidden content');
    approveReply(reply.id);

    const preview = getReplySafetyInfo(reply.id);
    assert.equal(preview.safetyEval.gates.find((g) => g.name === 'keyword_stoplist')?.passed, false);

    const result = sendReply(reply.id);
    assert.equal(result.safetyEval.allowed, false);
    assert.equal(result.safetyEval.gates.find((g) => g.name === 'keyword_stoplist')?.passed, false);
    assert.equal(getReplyQueueById(reply.id)?.status, 'failed');
  });

  await t.test('real reply flow sends only after all safety gates pass', () => {
    resetDb();
    addToWhitelist('contact', 'contact-1', 'Contact 1', { cooldownSeconds: 0 });
    const reply = freshReply('private', 'contact-1', 'safe reply');

    const approval = approveReply(reply.id);
    assert.equal(approval.safetyEval.allowed, true);

    const result = sendReply(reply.id);
    assert.equal(result.safetyEval.allowed, true);
    assert.equal(getReplyQueueById(reply.id)?.status, 'sent');
  });
});