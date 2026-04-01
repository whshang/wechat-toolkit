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
    """Not applicable for group chat messages — always False."""
    return False


def eval_repeated_question(rule: mru.MonitorRule, msg: dict) -> bool:
    """Not evaluated per-message in v1; requires state tracking."""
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
        except Exception:
            logger.exception("Error polling %s (%s)", chatroom_name, chatroom_id)
            # Continue to next chatroom — do not abort the loop.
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
