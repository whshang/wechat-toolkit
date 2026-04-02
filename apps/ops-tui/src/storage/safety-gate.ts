import { getDb } from './db.js';

// ─── Types ──────────────────────────────────────────────────────────────

/** The three allowed reply modes (safety model from spec) */
export type ReplyMode = 'suggest' | 'review' | 'auto';

/** Default recommended mode: approve-then-send */
export const DEFAULT_REPLY_MODE: ReplyMode = 'review';

/**
 * Hard runtime guard: automatic sending is not enabled yet.
 *
 * We may still preserve the config/schema vocabulary for `auto` because it is
 * part of the intended product model, but the real runtime must not treat that
 * as permission to auto-send until the end-to-end outbound send path is proven.
 */
export const AUTO_SEND_RUNTIME_ENABLED = false;

/** Result of a single safety gate evaluation */
export interface GateResult {
  name: GateName;
  passed: boolean;
  reason: string;
}

export type GateName = 'whitelist' | 'stoplist' | 'keyword_stoplist' | 'cooldown' | 'mode_check';

/** Complete safety evaluation result */
export interface SafetyEvaluation {
  allowed: boolean;
  gates: GateResult[];
  replyMode: ReplyMode;
  cooldownInfo: CooldownStatus | null;
}

export interface CooldownStatus {
  isOnCooldown: boolean;
  expiresAt: string | null;
  remainingSeconds: number;
  lastSendAt: string | null;
}

export interface StoplistEntry {
  id: string;
  target_type: 'group' | 'contact';
  target_id: string;
  target_name: string | null;
  reason: string;
  created_at: string;
}

export interface KeywordStoplistEntry {
  id: string;
  keyword: string;
  case_sensitive: number;
  reason: string | null;
  created_at: string;
}

export interface SafetyGateLogEntry {
  id: string;
  reply_id: string;
  gate_name: GateName;
  result: 'pass' | 'fail' | 'skip';
  detail: string | null;
  created_at: string;
}

export interface WhitelistEntry {
  id: string;
  target_type: 'group' | 'contact';
  target_id: string;
  target_name: string | null;
  auto_reply_mode: 'review' | 'auto';
  allowed_rule_categories: string | null;
  max_replies_per_day: number | null;
  cooldown_seconds: number | null;
  created_at: string;
}

// ─── Reply Mode ─────────────────────────────────────────────────────────

/** Get the current default reply mode */
export function getReplyMode(): ReplyMode {
  const db = getDb();
  const row = db.prepare("SELECT value FROM operator_preferences WHERE key = 'default.reply_mode'").get() as { value: string } | undefined;
  if (!row) return DEFAULT_REPLY_MODE;
  const mode = row.value as ReplyMode;
  return ['suggest', 'review', 'auto'].includes(mode) ? mode : DEFAULT_REPLY_MODE;
}

/** Set the default reply mode */
export function setReplyMode(mode: ReplyMode): void {
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO operator_preferences (key, value, updated_at) VALUES ('default.reply_mode', ?, datetime('now'))").run(mode);
}

// ─── Target Stoplist ────────────────────────────────────────────────────

/** Add a target to the stoplist (blocks ALL replies to this target) */
export function addToStoplist(
  targetType: 'group' | 'contact',
  targetId: string,
  targetName?: string,
  reason?: string,
): void {
  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    'INSERT OR REPLACE INTO target_stoplist (id, target_type, target_id, target_name, reason) VALUES (?, ?, ?, ?, ?)'
  ).run(id, targetType, targetId, targetName ?? null, reason ?? 'sensitive-target');
}

/** Remove a target from the stoplist */
export function removeFromStoplist(targetType: 'group' | 'contact', targetId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM target_stoplist WHERE target_type = ? AND target_id = ?').run(targetType, targetId);
}

/** Check if a target is on the stoplist */
export function isStoplisted(targetType: 'group' | 'contact', targetId: string): boolean {
  const db = getDb();
  const row = db.prepare(
    'SELECT COUNT(*) as cnt FROM target_stoplist WHERE target_type = ? AND target_id = ?'
  ).get(targetType, targetId) as { cnt: number };
  return row.cnt > 0;
}

/** List all stoplist entries */
export function listStoplist(): StoplistEntry[] {
  const db = getDb();
  return db.prepare('SELECT * FROM target_stoplist ORDER BY created_at DESC').all() as StoplistEntry[];
}

// ─── Keyword Stoplist ───────────────────────────────────────────────────

/** Add a keyword to the stoplist */
export function addKeywordStopword(keyword: string, caseSensitive = false, reason?: string): void {
  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    'INSERT INTO keyword_stoplist (id, keyword, case_sensitive, reason) VALUES (?, ?, ?, ?)'
  ).run(id, keyword, caseSensitive ? 1 : 0, reason ?? null);
}

/** Remove a keyword from the stoplist */
export function removeKeywordStopword(id: string): void {
  const db = getDb();
  db.prepare('DELETE FROM keyword_stoplist WHERE id = ?').run(id);
}

/** List all keyword stoplist entries */
export function listKeywordStoplist(): KeywordStoplistEntry[] {
  const db = getDb();
  return db.prepare('SELECT * FROM keyword_stoplist ORDER BY created_at DESC').all() as KeywordStoplistEntry[];
}

/** Check if a string contains any stoplisted keyword */
export function containsStoplistedKeyword(text: string): boolean {
  const db = getDb();
  const keywords = db.prepare('SELECT keyword, case_sensitive FROM keyword_stoplist')
    .all() as { keyword: string; case_sensitive: number }[];

  for (const entry of keywords) {
    const searchText = entry.case_sensitive ? text : text.toLowerCase();
    const searchKeyword = entry.case_sensitive ? entry.keyword : entry.keyword.toLowerCase();
    if (searchText.includes(searchKeyword)) {
      return true;
    }
  }
  return false;
}

// ─── Send Cooldown ──────────────────────────────────────────────────────

/** Get cooldown status for a target */
export function getTargetCooldownStatus(targetType: 'group' | 'contact', targetId: string): CooldownStatus {
  const db = getDb();
  const row = db.prepare(
    'SELECT expires_at, last_send_at, cooldown_seconds FROM send_cooldown WHERE target_type = ? AND target_id = ?'
  ).get(targetType, targetId) as { expires_at: string; last_send_at: string; cooldown_seconds: number } | undefined;

  if (!row) {
    return {
      isOnCooldown: false,
      expiresAt: null,
      remainingSeconds: 0,
      lastSendAt: null,
    };
  }

  const now = Date.now();
  const expiresAt = new Date(row.expires_at.replace(' ', 'T') + 'Z').getTime();
  const remainingMs = expiresAt - now;
  const remainingSeconds = remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;

  return {
    isOnCooldown: remainingSeconds > 0,
    expiresAt: row.expires_at,
    remainingSeconds,
    lastSendAt: row.last_send_at,
  };
}

/** Record a send event and start/update cooldown window */
export function recordCooldownSend(
  targetType: 'group' | 'contact',
  targetId: string,
  replyId: string,
): void {
  const db = getDb();
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);

  const whitelistRow = db.prepare(
    'SELECT cooldown_seconds FROM target_whitelist WHERE target_type = ? AND target_id = ?'
  ).get(targetType, targetId) as { cooldown_seconds: number | null } | undefined;
  const cooldownSeconds = whitelistRow?.cooldown_seconds ?? 3600;

  const expiresAt = new Date(Date.now() + cooldownSeconds * 1000)
    .toISOString().replace('T', ' ').slice(0, 19);

  db.prepare(
    `INSERT INTO send_cooldown (id, target_type, target_id, last_send_at, last_reply_id, cooldown_seconds, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(target_type, target_id) DO UPDATE SET
       last_send_at = excluded.last_send_at,
       last_reply_id = excluded.last_reply_id,
       cooldown_seconds = excluded.cooldown_seconds,
       expires_at = excluded.expires_at`
  ).run(crypto.randomUUID(), targetType, targetId, now, replyId, cooldownSeconds, expiresAt);
}

// ─── Whitelist ──────────────────────────────────────────────────────────

/** Check if a target is on the whitelist */
function isWhitelisted(targetType: 'group' | 'private', targetId: string): boolean {
  const db = getDb();
  const wlTargetType = targetType === 'private' ? 'contact' : targetType;
  const row = db.prepare(
    'SELECT COUNT(*) as cnt FROM target_whitelist WHERE target_type = ? AND target_id = ?'
  ).get(wlTargetType, targetId) as { cnt: number } | undefined;
  return (row?.cnt ?? 0) > 0;
}

/** Add a target to the whitelist */
export function addToWhitelist(
  targetType: 'group' | 'contact',
  targetId: string,
  targetName?: string,
  options?: {
    autoReplyMode?: 'review' | 'auto';
    maxRepliesPerDay?: number;
    cooldownSeconds?: number;
  },
): void {
  const db = getDb();
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT OR REPLACE INTO target_whitelist (id, target_type, target_id, target_name, auto_reply_mode, max_replies_per_day, cooldown_seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    targetType,
    targetId,
    targetName ?? null,
    options?.autoReplyMode ?? 'review',
    options?.maxRepliesPerDay ?? 5,
    options?.cooldownSeconds ?? 3600,
  );
}

export function removeFromWhitelist(targetType: 'group' | 'contact', targetId: string): void {
  const db = getDb();
  db.prepare('DELETE FROM target_whitelist WHERE target_type = ? AND target_id = ?').run(targetType, targetId);
}

export function listWhitelist(): WhitelistEntry[] {
  const db = getDb();
  return db.prepare('SELECT * FROM target_whitelist ORDER BY target_type, target_id').all() as WhitelistEntry[];
}

// ─── Safety Gate Evaluation ─────────────────────────────────────────────

/**
 * Evaluate all safety gates for a reply.
 * Default mode is approve-then-send (review).
 * No auto-send until ALL gates pass and the runtime explicitly enables it.
 *
 * Gates evaluated in order:
 * 1. Whitelist - target must be on the whitelist
 * 2. Stoplist - target must NOT be on the stoplist (blocks everything)
 * 3. Keyword stoplist - reply must not contain stoplisted keywords
 * 4. Cooldown - must not be in cooldown window for this target
 * 5. Mode check - determines send mode (suggest/review/auto)
 */
export function evaluateSafetyGates(
  targetType: 'group' | 'private',
  targetId: string,
  targetName: string | undefined | null,
  replyId: string,
  replyContent: string,
  options?: {
    persistLog?: boolean;
  },
): SafetyEvaluation {
  const gates: GateResult[] = [];
  const db = getDb();
  const wlTargetType = targetType === 'private' ? 'contact' : targetType;
  const persistLog = options?.persistLog ?? true;

  // Gate 1: Whitelist check
  const whitelisted = isWhitelisted(targetType, targetId);
  gates.push({
    name: 'whitelist',
    passed: whitelisted,
    reason: whitelisted
      ? `Target ${targetType}:${targetId} is on the whitelist`
      : `Target ${targetType}:${targetId} is NOT on the whitelist`,
  });

  // Gate 2: Stoplist check (blocks everything)
  const stoplisted = isStoplisted(wlTargetType, targetId);
  gates.push({
    name: 'stoplist',
    passed: !stoplisted,
    reason: stoplisted
      ? `Target ${wlTargetType}:${targetId} IS on the stoplist — BLOCKED`
      : `Target is not on the stoplist`,
  });

  // Gate 3: Keyword stoplist check
  const hasStopKeyword = containsStoplistedKeyword(replyContent);
  gates.push({
    name: 'keyword_stoplist',
    passed: !hasStopKeyword,
    reason: hasStopKeyword
      ? 'Reply content contains a stoplisted keyword — BLOCKED'
      : 'Reply content does not contain any stoplisted keywords',
  });

  // Gate 4: Cooldown check
  const cooldown = getTargetCooldownStatus(wlTargetType, targetId);
  const onCooldown = cooldown.isOnCooldown;
  gates.push({
    name: 'cooldown',
    passed: !onCooldown,
    reason: onCooldown
      ? `Target is on cooldown - ${cooldown.remainingSeconds}s remaining`
      : 'Cooldown window clear',
  });

  // Gate 5: Mode check
  const replyMode = getReplyMode();
  const autoModeBlocked = replyMode === 'auto' && !AUTO_SEND_RUNTIME_ENABLED;
  gates.push({
    name: 'mode_check',
    passed: !autoModeBlocked,
    reason: autoModeBlocked
      ? `Reply mode is 'auto', but auto-send runtime is still DISABLED until end-to-end safety and outbound delivery are proven`
      : `Reply mode is '${replyMode}' (suggest=manual, review=approve-then-send, auto=auto-send when explicitly enabled)`,
  });

  // Log all gate evaluations to the safety gate log when executing a real runtime check
  if (persistLog) {
    for (const gate of gates) {
      const id = crypto.randomUUID();
      const gateResult: 'pass' | 'fail' | 'skip' = gate.passed ? 'pass' : 'fail';
      db.prepare(
        'INSERT INTO safety_gate_log (id, reply_id, gate_name, result, detail) VALUES (?, ?, ?, ?, ?)'
      ).run(id, replyId, gate.name, gateResult, gate.reason);
    }
  }

  // Determine if sending is allowed: ALL gates must pass
  const allGatesPassed = gates.every(g => g.passed);

  return {
    allowed: allGatesPassed,
    gates,
    replyMode,
    cooldownInfo: cooldown,
  };
}

// ─── Safety Gate Audit Trail ────────────────────────────────────────────

/** Get safety gate log for a specific reply */
export function getSafetyGateLog(replyId: string): SafetyGateLogEntry[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM safety_gate_log WHERE reply_id = ? ORDER BY created_at ASC'
  ).all(replyId) as SafetyGateLogEntry[];
}

/** List all safety gate evaluations (paginated, for admin view) */
export function listSafetyGateLogs(limit = 50, offset = 0): SafetyGateLogEntry[] {
  const db = getDb();
  return db.prepare(
    'SELECT * FROM safety_gate_log ORDER BY created_at DESC LIMIT ? OFFSET ?'
  ).all(limit, offset) as SafetyGateLogEntry[];
}
