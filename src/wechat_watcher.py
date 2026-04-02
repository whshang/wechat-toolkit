#!/usr/bin/env python3
"""
Polling-based Watcher Loop (M2-2)

Periodically polls WeChat message databases for new content since the
last checkpoint, evaluates each new message against active monitor rules,
and creates alert records when rules match.

Design principles for v1:
  - Run as a managed interval *inside the TUI process* (not a daemon).
  - Decoupled from UI — output is SQLite alert records only.
  - Group chats first (primary focus per TODO).  Private & Moments
    support is structurally ready but not wired up yet.
  - Configurable poll interval (default 60 s).
  - Deduplication via ``dedupe_key`` to avoid duplicate alerts within
    the same poll window.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import sys
import time
from typing import Any, Protocol

# ─── Local imports (all relative to src/) ────────────────────

from monitor_migration import get_checkpoint, set_checkpoint, migrate
import monitor_rules_service as mru
from alerts_service import create as create_alert, send_notification


# ─── Logging ─────────────────────────────────────────────────

logger = logging.getLogger("watcher")


# ─── Message model returned by the data-access layer ─────────

class Msg(Protocol):
    """Minimal message shape.  Matches dict returned by wechat_query."""
    time: str          # human-readable timestamp
    sender: str        # sender display name (may be "")
    content: str       # normalized message text
    chatroom_id: str   # only populated for group chats


# ─── Data-access protocol ────────────────────────────────────
# Decouples the watcher from the actual query implementation so
# tests can inject a mock without touching WeChat databases.


class DataLayer(Protocol):
    def get_new_messages(
        self, chatroom_id: str, since_ts: int, contacts: dict | None = None,
    ) -> list[dict]:
        """Return new messages for *chatroom_id* that were created after *since_ts*."""
        ...

    def list_monitored_chatrooms(self) -> list[tuple[str, str]]:
        """Return ``(chatroom_id, display_name)`` pairs to watch."""
        ...

    def get_contacts(self) -> dict:
        """Return wxid -> nick_name mapping."""
        ...

    def get_recent_sessions(self, limit: int = 100) -> list[dict]:
        """Return recent session summaries for no-reply timeout evaluation."""
        ...

    def get_recent_moments(self, days: int = 1, limit: int = 200) -> list[dict]:
        """Return recent Moments timeline items for topic evaluation."""
        ...


# ─── Default implementation (wraps wechat_query) ─────────────

class WechatDataLayer:
    """Real data access via ``wechat_query`` + ``wechat_keys``."""

    def __init__(self, cache: dict | None = None):
        if cache is None:
            # Defer heavy import until __init__ is called.
            import wechat_keys
            cache = wechat_keys.load_keys_cache()
        self._cache = cache

    def get_contacts(self) -> dict:
        import wechat_query
        return wechat_query.resolve_contacts(self._cache)

    def list_monitored_chatrooms(self) -> list[tuple[str, str]]:
        """Return all groups as candidate watch targets.

        In v1 we monitor *all* groups.  Later versions will filter
        based on operator preferences or explicit watch-list rules.
        """
        import wechat_query
        groups = wechat_query.list_groups(self._cache)
        return [(gid, name) for gid, name in groups]

    def get_new_messages(
        self, chatroom_id: str, since_ts: int, contacts: dict | None = None,
    ) -> list[dict]:
        """Fetch messages since *since_ts* for the given chatroom.

        The caller is responsible for tracking *since_ts* via checkpoints.
        Returns dicts with ``time``, ``sender``, ``content`` keys.
        """
        import wechat_query
        return wechat_query.get_messages(
            self._cache,
            chatroom_id,
            days=1,                      # we only need the last day; checkpoint does the rest
            contacts=contacts,
            limit=2000,                  # reasonable batch size per poll
        )

    def get_recent_sessions(self, limit: int = 100) -> list[dict]:
        import wechat_query
        return wechat_query.get_recent_sessions(self._cache, limit=limit)

    def get_recent_moments(self, days: int = 1, limit: int = 200) -> list[dict]:
        import wechat_sns
        return wechat_sns.get_sns_timeline(self._cache, days=days, limit=limit)


# ─── Rule evaluators ────────────────────────────────────────
# Each evaluator receives a ``MonitorRule`` config dict and a
# message dict, returns True when the rule fires.

_EPOCH_RE = re.compile(r'^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}')


def _msg_epoch(msg: dict) -> int:
    """Best-effort unix epoch for a message's ``time`` field."""
    raw = msg.get("time", "")
    if not raw:
        return 0
    try:
        return int(time.mktime(time.strptime(raw[:19], "%Y-%m-%d %H:%M:%S")))
    except Exception:
        try:
            return int(time.mktime(time.strptime(raw[:19], "%Y-%m-%dT%H:%M:%S")))
        except Exception:
            return 0


def _session_epoch(session: dict) -> int:
    """Best-effort unix epoch for a recent-session row's ``time`` field."""
    return _msg_epoch(session)


def _moment_epoch(moment: dict) -> int:
    """Best-effort unix epoch for a moment row."""
    raw = moment.get("create_time")
    if isinstance(raw, (int, float)) and raw > 0:
        return int(raw)
    return _msg_epoch({"time": moment.get("time_str", "")})


def _normalize_text(text: str) -> str:
    text = (text or "").strip().lower()
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"[\?？!！,，.。:：;；、\-—~～'\"“”‘’()（）\[\]{}<>]", "", text)
    return text


def _looks_like_question(text: str) -> bool:
    raw = (text or "").strip()
    if not raw:
        return False
    return ("?" in raw) or ("？" in raw) or raw.endswith(("吗", "嘛", "么", "呢"))


def eval_keyword_match(rule: mru.MonitorRule, msg: dict) -> bool:
    """Fire when message content contains any of the configured keywords."""
    keywords = rule["config"].get("keywords", [])
    if not keywords:
        return False
    case_sensitive = rule["config"].get("case_sensitive", False)
    content = msg.get("content", "")
    text = content if case_sensitive else content.lower()
    needles = keywords if case_sensitive else [k.lower() for k in keywords]
    return any(kw in text for kw in needles)


def eval_sender_match(rule: mru.MonitorRule, msg: dict) -> bool:
    """Fire when the sender wxid/remark matches a configured list."""
    senders = rule["config"].get("senders", [])
    if not senders:
        return False
    sender = msg.get("sender", "")
    return sender in senders


def eval_group_match(rule: mru.MonitorRule, msg: dict) -> bool:
    """Fire when the message comes from one of the configured groups."""
    group_ids = rule["config"].get("group_ids", [])
    if not group_ids:
        return False
    chatroom_id = msg.get("chatroom_id", "")
    return chatroom_id in group_ids


def eval_moments_topic(rule: mru.MonitorRule, msg: dict) -> bool:
    """Fire when a Moments item matches configured topics in text/title metadata."""
    topics = rule["config"].get("topics", [])
    if not topics:
        return False
    haystack = " ".join(
        str(msg.get(k, ""))
        for k in ("text", "link_title", "finder_desc", "finder_nickname", "weapp_title")
    ).strip()
    if not haystack:
        return False
    case_sensitive = rule["config"].get("case_sensitive", False)
    text = haystack if case_sensitive else haystack.lower()
    needles = topics if case_sensitive else [str(t).lower() for t in topics]
    return any(topic and topic in text for topic in needles)


def eval_repeated_question(rule: mru.MonitorRule, msg: dict) -> bool:
    """Per-message repeated-question evaluation is handled by batch state logic."""
    return False


EVALUATOR_BY_TYPE: dict[str, Any] = {
    "keyword_match": eval_keyword_match,
    "sender_match": eval_sender_match,
    "group_match": eval_group_match,
    "moments_topic": eval_moments_topic,
    "no_reply_timeout": lambda _r, _m: False,   # stateful, skip in v1 per-message loop
    "repeated_question": eval_repeated_question,
}


# ─── Deduplication ──────────────────────────────────────────

def _dedupe_key(rule_id: int, msg: dict) -> str:
    """Stable dedup key per (rule, message)."""
    content_snippet = msg.get("content", "")[:80]
    raw = f"{rule_id}:{msg.get('time', '')}:{content_snippet}"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _dedupe_key_for_moment(rule_id: int, moment: dict) -> str:
    content_snippet = str(moment.get("text", ""))[:80]
    raw = f"{rule_id}:{moment.get('create_time', '')}:{moment.get('username', '')}:{content_snippet}"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _dedupe_key_for_session(rule_id: int, session: dict) -> str:
    raw = f"{rule_id}:{session.get('username', '')}:{session.get('time', '')}:{session.get('summary', '')[:80]}"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _matches_sender_scope(rule: mru.MonitorRule, sender_name: str) -> bool:
    senders = rule.get("config", {}).get("senders")
    if not senders:
        return True
    return sender_name in senders


def _matches_group_scope(rule: mru.MonitorRule, group_id: str) -> bool:
    group_ids = rule.get("config", {}).get("group_ids")
    if not group_ids:
        return True
    return group_id in group_ids


def _collect_repeated_question_matches(
    rule: mru.MonitorRule,
    messages: list[dict],
    last_ts: int,
) -> list[dict]:
    """Return new messages that satisfy the repeated-question rule within the window."""
    cfg = rule.get("config", {})
    window_seconds = int(cfg.get("window_seconds", 0) or 0)
    min_occurrences = int(cfg.get("min_occurrences", 0) or 0)
    if window_seconds <= 0 or min_occurrences < 2:
        return []

    grouped: dict[tuple[str, str], list[dict]] = {}
    for msg in messages:
        sender = msg.get("sender", "")
        if not sender or not _matches_sender_scope(rule, sender):
            continue
        if not _matches_group_scope(rule, msg.get("chatroom_id", "")):
            continue
        content = msg.get("content", "")
        if not _looks_like_question(content):
            continue
        normalized = _normalize_text(content)
        if not normalized:
            continue
        grouped.setdefault((sender, normalized), []).append(msg)

    matches: list[dict] = []
    for same_msgs in grouped.values():
        same_msgs.sort(key=_msg_epoch)
        for idx, msg in enumerate(same_msgs):
            msg_epoch = _msg_epoch(msg)
            if msg_epoch <= last_ts:
                continue
            recent = [
                prev for prev in same_msgs[: idx + 1]
                if 0 <= msg_epoch - _msg_epoch(prev) <= window_seconds
            ]
            if len(recent) >= min_occurrences:
                annotated = dict(msg)
                annotated["repeat_count"] = len(recent)
                matches.append(annotated)
    return matches


# ─── Core poll cycle ────────────────────────────────────────

def poll_single_chatroom(
    chatroom_id: str,
    chatroom_name: str,
    rules: list[mru.MonitorRule],
    contacts: dict,
    data: DataLayer,
) -> int:
    """Poll a single chatroom, evaluate rules, create alerts.

    Returns the number of new alerts created.
    """
    last_ts = get_checkpoint(chatroom_id)
    if last_ts is None:
        # First watch — use current time as baseline, no backfill.
        now = int(time.time())
        set_checkpoint(chatroom_id, now)
        logger.info("[%s] first poll, set baseline to %s", chatroom_name, now)
        return 0

    messages = data.get_new_messages(chatroom_id, last_ts, contacts)
    if not messages:
        return 0

    now = int(time.time())
    alert_count = 0
    for msg in messages:
        msg_epoch = _msg_epoch(msg)
        if msg_epoch <= last_ts:
            continue  # already processed
        msg["chatroom_id"] = chatroom_id
        for rule in rules:
            evaluator = EVALUATOR_BY_TYPE.get(rule["type"])
            if evaluator is None:
                continue
            if not evaluator(rule, msg):
                continue

            dk = _dedupe_key(rule["id"], msg)
            result = create_alert(
                rule_id=rule["id"],
                alert_type=rule["type"],
                source_type="group",
                source_id=chatroom_id,
                source_name=chatroom_name,
                content=msg.get("content", "")[:500],
                sender_id=msg.get("sender", ""),
                sender_name=msg.get("sender", ""),
                msg_create_time=msg.get("time", ""),
                dedupe_key=dk,
            )
            if result is not None:
                mru.increment_match_count(rule["id"], triggered_at=msg.get("time", ""))
                alert_count += 1
                # Send macOS local notification (M2-4).
                rule_label = rule.get("config", {}).get("name") or rule["type"]
                send_notification(result, rule_name=rule_label)
            logger.debug(
                "[%s] rule %d (%s) matched: %s",
                chatroom_name, rule["id"], rule["type"], msg.get("content", "")[:60],
            )

    # Advance checkpoint.
    max_epoch = max((_msg_epoch(m) for m in messages if m.get("time")), default=last_ts)
    set_checkpoint(chatroom_id, max(now, max_epoch))
    logger.info(
        "[%s] polled %d messages, %d alerts, checkpoint -> %s",
        chatroom_name, len(messages), alert_count, now,
    )
    return alert_count


def poll_repeated_questions(
    chatroom_id: str,
    chatroom_name: str,
    rules: list[mru.MonitorRule],
    contacts: dict,
    data: DataLayer,
) -> int:
    """Evaluate repeated-question rules for one chatroom."""
    repeated_rules = [r for r in rules if r["type"] == "repeated_question"]
    if not repeated_rules:
        return 0

    last_ts = get_checkpoint(chatroom_id)
    if last_ts is None:
        return 0

    messages = data.get_new_messages(chatroom_id, last_ts, contacts)
    if not messages:
        return 0

    for msg in messages:
        msg["chatroom_id"] = chatroom_id

    alert_count = 0
    for rule in repeated_rules:
        for msg in _collect_repeated_question_matches(rule, messages, last_ts):
            dk = _dedupe_key(rule["id"], msg)
            result = create_alert(
                rule_id=rule["id"],
                alert_type=rule["type"],
                source_type="group",
                source_id=chatroom_id,
                source_name=chatroom_name,
                content=f"{msg.get('content', '')[:400]} (repeated {msg.get('repeat_count', 0)}x)",
                sender_id=msg.get("sender", ""),
                sender_name=msg.get("sender", ""),
                msg_create_time=msg.get("time", ""),
                dedupe_key=dk,
            )
            if result is not None:
                mru.increment_match_count(rule["id"], triggered_at=msg.get("time", ""))
                alert_count += 1
                rule_label = rule.get("config", {}).get("name") or rule["type"]
                send_notification(result, rule_name=rule_label)
    return alert_count


def poll_moments(
    data: DataLayer,
    rules: list[mru.MonitorRule],
) -> int:
    """Poll recent Moments timeline and emit topic alerts."""
    moment_rules = [r for r in rules if r["type"] == "moments_topic"]
    if not moment_rules:
        return 0

    checkpoint_id = "__moments__"
    last_ts = get_checkpoint(checkpoint_id)
    if last_ts is None:
        now = int(time.time())
        set_checkpoint(checkpoint_id, now)
        logger.info("[moments] first poll, set baseline to %s", now)
        return 0

    moments = data.get_recent_moments(days=2, limit=200)
    if not moments:
        return 0

    now = int(time.time())
    alert_count = 0
    for moment in moments:
        moment_epoch = _moment_epoch(moment)
        if moment_epoch <= last_ts:
            continue
        for rule in moment_rules:
            if not eval_moments_topic(rule, moment):
                continue
            dk = _dedupe_key_for_moment(rule["id"], moment)
            source_name = moment.get("nickname") or moment.get("username") or "Moments"
            result = create_alert(
                rule_id=rule["id"],
                alert_type=rule["type"],
                source_type="moments",
                source_id=str(moment.get("username", "moments")),
                source_name=str(source_name),
                content=str(moment.get("text", ""))[:500],
                sender_id=str(moment.get("username", "")) or None,
                sender_name=str(source_name),
                msg_create_time=moment.get("time_str", "") or None,
                dedupe_key=dk,
            )
            if result is not None:
                mru.increment_match_count(rule["id"], triggered_at=moment.get("time_str", "") or None)
                alert_count += 1
                rule_label = rule.get("config", {}).get("name") or rule["type"]
                send_notification(result, rule_name=rule_label)

    max_epoch = max((_moment_epoch(m) for m in moments), default=last_ts)
    set_checkpoint(checkpoint_id, max(now, max_epoch))
    return alert_count


def poll_no_reply_timeouts(
    data: DataLayer,
    rules: list[mru.MonitorRule],
) -> int:
    """Evaluate no-reply timeout rules against recent session summaries."""
    timeout_rules = [r for r in rules if r["type"] == "no_reply_timeout"]
    if not timeout_rules:
        return 0

    baseline_id = "__no_reply_timeout__"
    baseline = get_checkpoint(baseline_id)
    if baseline is None:
        baseline = int(time.time())
        set_checkpoint(baseline_id, baseline)
        logger.info("[no-reply] first poll, set baseline to %s", baseline)
        return 0

    now = int(time.time())
    sessions = data.get_recent_sessions(limit=200)
    alert_count = 0
    for session in sessions:
        session_epoch = _session_epoch(session)
        username = session.get("username", "")
        if not username or session_epoch < baseline:
            continue
        source_type = "group" if str(username).endswith("@chatroom") else "private"
        source_name = session.get("sender") or username
        for rule in timeout_rules:
            cfg = rule.get("config", {})
            timeout_seconds = int(cfg.get("timeout_seconds", 0) or 0)
            if timeout_seconds <= 0:
                continue
            scope = cfg.get("scope", "all")
            if scope == "group" and source_type != "group":
                continue
            if scope == "private" and source_type != "private":
                continue
            if cfg.get("senders") and source_name not in cfg.get("senders", []):
                continue
            if cfg.get("group_ids") and username not in cfg.get("group_ids", []):
                continue
            if now - session_epoch < timeout_seconds:
                continue

            dk = _dedupe_key_for_session(rule["id"], session)
            content = f"No reply within {timeout_seconds}s: {session.get('summary', '')}".strip()
            result = create_alert(
                rule_id=rule["id"],
                alert_type=rule["type"],
                source_type=source_type,
                source_id=str(username),
                source_name=str(source_name),
                content=content[:500],
                sender_id=str(username),
                sender_name=str(source_name),
                msg_create_time=session.get("time", "") or None,
                dedupe_key=dk,
            )
            if result is not None:
                mru.increment_match_count(rule["id"], triggered_at=session.get("time", "") or None)
                alert_count += 1
                rule_label = rule.get("config", {}).get("name") or rule["type"]
                send_notification(result, rule_name=rule_label)
    return alert_count


def poll_all(
    data: DataLayer,
    rule_filter: str | None = None,
    enabled_only: bool = True,
) -> int:
    """Run one full poll cycle over all monitored chatrooms.

    Returns the total number of alerts created across all rooms.
    """
    migrate()  # ensure schema is up to date

    rules = mru.list_rules(rule_type=rule_filter, enabled_only=enabled_only)
    if not rules:
        logger.info("No active rules — skipping poll")
        return 0

    contacts = data.get_contacts()
    chatrooms = data.list_monitored_chatrooms()
    total = 0
    for chatroom_id, chatroom_name in chatrooms:
        try:
            total += poll_single_chatroom(
                chatroom_id, chatroom_name, rules, contacts, data,
            )
            total += poll_repeated_questions(
                chatroom_id, chatroom_name, rules, contacts, data,
            )
        except Exception:
            logger.exception("Error polling %s (%s)", chatroom_name, chatroom_id)
            # Continue to next chatroom — do not abort the loop.
    try:
        total += poll_moments(data, rules)
    except Exception:
        logger.exception("Error polling moments")
    try:
        total += poll_no_reply_timeouts(data, rules)
    except Exception:
        logger.exception("Error polling no-reply timeouts")
    return total


# ─── Managed interval runner ────────────────────────────────

def run_loop(
    interval_seconds: float = 60.0,
    *,
    data: DataLayer | None = None,
    on_poll_done: Any | None = None,
    stop_event: Any = None,
) -> None:
    """Run the watcher loop at a fixed interval.

    Args:
        interval_seconds: Seconds between polls (default 60).
        data:             Data-access layer (defaults to WechatDataLayer).
        on_poll_done:     Optional callable ``(total_alerts: int) -> None``
                          invoked after each poll cycle.
        stop_event:       Optional ``threading.Event`` to gracefully stop the loop.
                          When not provided the loop runs forever.
    """
    if data is None:
        data = WechatDataLayer()

    logger.info(
        "Watcher started — interval=%.0fs, rules will be evaluated on each poll",
        interval_seconds,
    )

    while True:
        if stop_event and stop_event.is_set():
            logger.info("Watcher stopping (stop_event set)")
            break

        try:
            total = poll_all(data)
            if on_poll_done:
                on_poll_done(total)
        except Exception:
            logger.exception("Uncaught error in poll cycle")

        if stop_event and stop_event.wait(timeout=interval_seconds):
            logger.info("Watcher stopping (stop_event set during sleep)")
            break


# ─── CLI entry-point for standalone testing ─────────────────

if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(name)s] %(levelname)s %(message)s",
        stream=sys.stderr,
    )
    interval = 60.0
    if len(sys.argv) > 1:
        try:
            interval = float(sys.argv[1])
        except ValueError:
            print(f"Usage: {sys.argv[0]} [interval_seconds]", file=sys.stderr)
            sys.exit(1)
    run_loop(interval_seconds=interval)
