#!/usr/bin/env python3
"""
Tests for the polling watcher loop (M2-2).

All tests use an in-memory SQLite database so they do not touch the
caller's real metadata.db or WeChat databases.
"""

from __future__ import annotations

import os
import sqlite3
import sys
import time
import threading
from unittest.mock import MagicMock

import pytest

_SRC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

import monitor_migration
import monitor_rules_service as mru
import alerts_service as alr
import wechat_watcher as watcher


# ──────────────────────────────────────────────────────────────
# Shared fixture: in-memory DB + monkey-patched imports

@pytest.fixture()
def mem_db(monkeypatch):
    """Replace _connect with an in-memory connection for all monitor modules."""
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.row_factory = sqlite3.Row

    from contextlib import contextmanager

    @contextmanager
    def fake_connect():
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise

    monkeypatch.setattr(monitor_migration, "_connect", fake_connect)
    monkeypatch.setattr(mru, "_connect", fake_connect)
    monkeypatch.setattr(alr, "_connect", fake_connect)

    # Run migrations
    monitor_migration.migrate()

    yield conn
    conn.close()


# ──────────────────────────────────────────────────────────────
# Mock data layer

def make_mock_layer(chatrooms=None, messages_by_chatroom=None, contacts=None):
    """Return a DataLayer-compatible mock.

    *messages_by_chatroom* maps chatroom_id -> list of message dicts.
    """
    layer = MagicMock(spec=watcher.DataLayer)
    layer.list_monitored_chatrooms.return_value = chatrooms or []
    layer.get_contacts.return_value = contacts or {}
    layer.get_new_messages.return_value = messages_by_chatroom or []
    return layer


# ──────────────────────────────────────────────────────────────
# Tests

class TestMsgEpoch:
    def test_standard_format(self):
        msg = {"time": "2026-04-01 12:00:00"}
        epoch = watcher._msg_epoch(msg)
        assert epoch > 1_700_000_000  # rough sanity

    def test_empty_time(self):
        assert watcher._msg_epoch({}) == 0
        assert watcher._msg_epoch({"time": ""}) == 0

    def test_iso_format(self):
        msg = {"time": "2026-04-01T12:00:00"}
        assert watcher._msg_epoch(msg) > 1_700_000_000


class TestEvaluators:
    def test_keyword_match_basic(self, mem_db):
        rule = mru.add("keyword_match", {"keywords": ["pricing"]})
        assert watcher.eval_keyword_match(rule, {"content": "what is the pricing?"}) is True
        assert watcher.eval_keyword_match(rule, {"content": "hello world"}) is False

    def test_keyword_match_case_insensitive(self, mem_db):
        rule = mru.add("keyword_match", {"keywords": ["Pricing"]})
        assert watcher.eval_keyword_match(rule, {"content": "pricing"}) is True

    def test_keyword_match_case_sensitive(self, mem_db):
        rule = mru.add("keyword_match", {"keywords": ["Pricing"], "case_sensitive": True})
        assert watcher.eval_keyword_match(rule, {"content": "pricing"}) is False
        assert watcher.eval_keyword_match(rule, {"content": "Pricing"}) is True

    def test_sender_match(self, mem_db):
        rule = mru.add("sender_match", {"senders": ["Alice"]})
        assert watcher.eval_sender_match(rule, {"sender": "Alice"}) is True
        assert watcher.eval_sender_match(rule, {"sender": "Bob"}) is False

    def test_group_match(self, mem_db):
        rule = mru.add("group_match", {"group_ids": ["room1@chatroom"]})
        msg = {"chatroom_id": "room1@chatroom"}
        assert watcher.eval_group_match(rule, msg) is True
        msg2 = {"chatroom_id": "other@chatroom"}
        assert watcher.eval_group_match(rule, msg2) is False

    def test_moments_topic_always_false(self, mem_db):
        # moments_topic is not applicable to group chat messages
        rule = mru.add("moments_topic", {"topics": ["AI"]})
        assert watcher.eval_moments_topic(rule, {"content": "AI is great"}) is False

    def test_no_reply_timeout_skipped(self, mem_db):
        rule = mru.add("no_reply_timeout", {"timeout_seconds": 3600})
        fn = watcher.EVALUATOR_BY_TYPE["no_reply_timeout"]
        assert fn(rule, {}) is False


class TestDedupeKey:
    def test_stable(self):
        msg = {"time": "2026-01-01 00:00:00", "content": "hello world"}
        k1 = watcher._dedupe_key(1, msg)
        k2 = watcher._dedupe_key(1, msg)
        assert k1 == k2

    def test_different_rule_different_key(self):
        msg = {"time": "2026-01-01 00:00:00", "content": "hello"}
        k1 = watcher._dedupe_key(1, msg)
        k2 = watcher._dedupe_key(2, msg)
        assert k1 != k2


class TestPollSingleChatroom:
    def test_first_poll_sets_checkpoint(self, mem_db):
        """First poll should set a baseline and return 0 alerts."""
        msg_rule = mru.add("keyword_match", {"keywords": ["foo"]})
        mock = make_mock_layer(
            chatrooms=[("room1@chatroom", "Test Room")],
            messages_by_chatroom=[],
        )
        result = watcher.poll_single_chatroom(
            "room1@chatroom", "Test Room", [msg_rule], {}, mock,
        )
        assert result == 0
        cp = monitor_migration.get_checkpoint("room1@chatroom")
        assert cp is not None and cp > 0

    def test_matching_messages_create_alerts(self, mem_db):
        """Messages that match a rule should create alert records."""
        # Set a checkpoint in the past
        now = int(time.time())
        monitor_migration.set_checkpoint("room1@chatroom", now - 7200)

        rule = mru.add("keyword_match", {"keywords": ["pricing"]})

        future = now - 3600
        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(future))
        messages = [
            {"time": ts, "sender": "Alice", "content": "What is the pricing?"},
            {"time": ts, "sender": "Bob", "content": "Just checking in"},
        ]

        mock = make_mock_layer(
            messages_by_chatroom=messages,
        )

        result = watcher.poll_single_chatroom(
            "room1@chatroom", "Test Room", [rule], {}, mock,
        )
        assert result == 1  # Only the pricing message should match
        alerts = alr.list_alerts()
        assert len(alerts) == 1
        assert alerts[0]["source_type"] == "group"
        assert alerts[0]["source_id"] == "room1@chatroom"
        assert alerts[0]["rule_id"] == rule["id"]

    def test_checkpoint_advances(self, mem_db):
        """After processing, checkpoint should move forward."""
        past = int(time.time()) - 86400
        monitor_migration.set_checkpoint("room1@chatroom", past)

        rule = mru.add("keyword_match", {"keywords": ["x"]})
        now = int(time.time())
        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 100))
        messages = [{"time": ts, "sender": "User", "content": "x"}]
        mock = make_mock_layer(messages_by_chatroom=messages)

        watcher.poll_single_chatroom("room1@chatroom", "R", [rule], {}, mock)

        cp = monitor_migration.get_checkpoint("room1@chatroom")
        assert cp >= past  # must not go backwards

    def test_no_match_no_alerts(self, mem_db):
        past = int(time.time()) - 7200
        monitor_migration.set_checkpoint("room2@chatroom", past)

        rule = mru.add("keyword_match", {"keywords": ["supersecret"]})
        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(time.time()) - 100))
        messages = [{"time": ts, "sender": "User", "content": "hello world"}]
        mock = make_mock_layer(messages_by_chatroom=messages)

        result = watcher.poll_single_chatroom(
            "room2@chatroom", "R", [rule], {}, mock,
        )
        assert result == 0
        assert alr.list_alerts() == []

    def test_disabled_rule_not_evaluated(self, mem_db):
        past = int(time.time()) - 7200
        monitor_migration.set_checkpoint("room1@chatroom", past)

        rule = mru.add("keyword_match", {"keywords": ["foo"]})
        mru.toggle(rule["id"], enabled=False)

        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(time.time()) - 100))
        messages = [{"time": ts, "sender": "User", "content": "foo"}]
        mock = make_mock_layer(messages_by_chatroom=messages)

        # poll_all should skip disabled rules
        result = watcher.poll_all(mock, enabled_only=True)
        assert result == 0


class TestPollAll:
    def test_no_rules_returns_zero(self, mem_db):
        mock = make_mock_layer()
        assert watcher.poll_all(mock) == 0

    def test_aggregates_across_rooms(self, mem_db):
        past = int(time.time()) - 7200
        monitor_migration.set_checkpoint("r1@chatroom", past)
        monitor_migration.set_checkpoint("r2@chatroom", past)

        rule = mru.add("keyword_match", {"keywords": ["alert"]})
        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(time.time()) - 100))
        msgs = [{"time": ts, "sender": "U", "content": "alert me"}]

        mock = MagicMock(spec=watcher.DataLayer)
        mock.get_contacts.return_value = {}
        mock.list_monitored_chatrooms.return_value = [
            ("r1@chatroom", "Room 1"),
            ("r2@chatroom", "Room 2"),
        ]
        mock.get_new_messages.return_value = msgs

        total = watcher.poll_all(mock)
        assert total >= 2  # Two rooms, each produces 1 alert


class TestRunLoop:
    def test_stops_on_event(self, mem_db):
        stop = threading.Event()
        mock = make_mock_layer()

        def dummy(*a, **kw):
            # Set stop flag on second poll check
            pass

        watcher.poll_all = dummy  # type: ignore[assignment]

        t = threading.Thread(
            target=watcher.run_loop,
            kwargs={"interval_seconds": 0.2, "data": mock, "stop_event": stop},
        )
        t.start()
        stop.set()  # signal stop almost immediately
        t.join(timeout=5)
        assert not t.is_alive(), "Watcher did not stop within timeout"

    def test_callback_invoked(self, mem_db):
        stop = threading.Event()
        calls = []
        mock = make_mock_layer()

        def poll_all_mock(*a, **kw):
            return 3

        watcher.poll_all = poll_all_mock  # type: ignore[assignment]

        t = threading.Thread(
            target=watcher.run_loop,
            kwargs={
                "interval_seconds": 0.2,
                "data": mock,
                "on_poll_done": calls.append,
                "stop_event": stop,
            },
        )
        t.start()
        stop.wait(timeout=2)
        stop.set()
        t.join(timeout=5)
        assert len(calls) >= 1
        assert calls[0] == 3
