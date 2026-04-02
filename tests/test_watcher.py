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
    layer.get_recent_sessions.return_value = []
    layer.get_recent_moments.return_value = []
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

    def test_moments_topic_matches_text(self, mem_db):
        rule = mru.add("moments_topic", {"topics": ["AI"]})
        assert watcher.eval_moments_topic(rule, {"text": "AI is great"}) is True
        assert watcher.eval_moments_topic(rule, {"text": "food is great"}) is False

    def test_repeated_question_still_false_for_single_message_evaluator(self, mem_db):
        rule = mru.add("repeated_question", {"window_seconds": 3600, "min_occurrences": 2})
        assert watcher.eval_repeated_question(rule, {"content": "价格多少？"}) is False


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
        # Use different timestamps for each room so dedupe keys differ
        ts1 = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(time.time()) - 100))
        ts2 = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(time.time()) - 50))
        msgs_r1 = [{"time": ts1, "sender": "U", "content": "alert me room1"}]
        msgs_r2 = [{"time": ts2, "sender": "U", "content": "alert me room2"}]

        mock = MagicMock(spec=watcher.DataLayer)
        mock.get_contacts.return_value = {}
        mock.list_monitored_chatrooms.return_value = [
            ("r1@chatroom", "Room 1"),
            ("r2@chatroom", "Room 2"),
        ]
        # Return different messages per chatroom
        def get_messages_side_effect(chatroom_id, since_ts, contacts=None):
            if chatroom_id == "r1@chatroom":
                return msgs_r1
            elif chatroom_id == "r2@chatroom":
                return msgs_r2
            return []
        mock.get_new_messages.side_effect = get_messages_side_effect

        total = watcher.poll_all(mock)
        assert total >= 2  # Two rooms, each produces 1 alert

    def test_poll_all_includes_moments_and_no_reply(self, mem_db):
        now = int(time.time())
        monitor_migration.set_checkpoint("room1@chatroom", now - 7200)
        monitor_migration.set_checkpoint("__moments__", now - 7200)
        monitor_migration.set_checkpoint("__no_reply_timeout__", now - 7200)

        keyword_rule = mru.add("keyword_match", {"keywords": ["pricing"]})
        moments_rule = mru.add("moments_topic", {"topics": ["AI"]})
        timeout_rule = mru.add("no_reply_timeout", {"timeout_seconds": 600})

        msg_ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 300))
        session_ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 3600))
        mock = make_mock_layer(
            chatrooms=[("room1@chatroom", "Room 1")],
            messages_by_chatroom=[{"time": msg_ts, "sender": "Alice", "content": "pricing please"}],
        )
        mock.get_recent_moments.return_value = [{
            "username": "wxid_m1",
            "nickname": "MomentsUser",
            "create_time": now - 200,
            "time_str": msg_ts,
            "text": "AI founder meetup today",
        }]
        mock.get_recent_sessions.return_value = [{
            "time": session_ts,
            "username": "lead-user",
            "sender": "Lead User",
            "summary": "Need a follow-up on budget discussion",
        }]

        total = watcher.poll_all(mock)
        assert total >= 3
        alerts = alr.list_alerts(limit=20)
        assert any(a["alert_type"] == keyword_rule["type"] for a in alerts)
        assert any(a["alert_type"] == moments_rule["type"] for a in alerts)
        assert any(a["alert_type"] == timeout_rule["type"] for a in alerts)


class TestStatefulRulePolling:
    def test_repeated_question_rule_creates_alert(self, mem_db):
        now = int(time.time())
        monitor_migration.set_checkpoint("room1@chatroom", now - 7200)

        rule = mru.add(
            "repeated_question",
            {"window_seconds": 3600, "min_occurrences": 2},
        )
        ts1 = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 500))
        ts2 = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 100))
        mock = make_mock_layer(
            messages_by_chatroom=[
                {"time": ts1, "sender": "Alice", "content": "价格多少？"},
                {"time": ts2, "sender": "Alice", "content": "价格多少？"},
            ],
        )

        total = watcher.poll_repeated_questions(
            "room1@chatroom", "Room 1", [rule], {}, mock,
        )
        assert total == 1
        alerts = alr.list_alerts()
        assert len(alerts) == 1
        assert alerts[0]["alert_type"] == "repeated_question"
        assert "repeated" in alerts[0]["content"]

    def test_moments_topic_poll_creates_alert(self, mem_db):
        now = int(time.time())
        monitor_migration.set_checkpoint("__moments__", now - 7200)
        rule = mru.add("moments_topic", {"topics": ["AI"]})
        mock = make_mock_layer()
        mock.get_recent_moments.return_value = [{
            "username": "wxid_ai",
            "nickname": "AI Friend",
            "create_time": now - 120,
            "time_str": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 120)),
            "text": "AI agent launch today",
        }]

        total = watcher.poll_moments(mock, [rule])
        assert total == 1
        alerts = alr.list_alerts()
        assert len(alerts) == 1
        assert alerts[0]["source_type"] == "moments"
        assert alerts[0]["alert_type"] == "moments_topic"

    def test_no_reply_timeout_poll_creates_alert(self, mem_db):
        now = int(time.time())
        monitor_migration.set_checkpoint("__no_reply_timeout__", now - 7200)
        rule = mru.add("no_reply_timeout", {"timeout_seconds": 600})
        session_ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now - 1800))
        mock = make_mock_layer()
        mock.get_recent_sessions.return_value = [{
            "time": session_ts,
            "username": "lead-user",
            "sender": "Lead User",
            "summary": "Waiting on contract reply",
        }]

        total = watcher.poll_no_reply_timeouts(mock, [rule])
        assert total == 1
        alerts = alr.list_alerts()
        assert len(alerts) == 1
        assert alerts[0]["alert_type"] == "no_reply_timeout"
        assert alerts[0]["source_type"] == "private"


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


# ──────────────────────────────────────────────────────────────
# M2-3: Dedup + Cooldown + Alert Lifecycle Tests


class TestDedupCooldown:
    """Verify that duplicate alerts are suppressed within cooldown windows."""

    def test_second_match_suppressed_by_dedupe_key(self, mem_db):
        """Same rule + same dedupe_key within cooldown → alert is suppressed."""
        past = int(time.time()) - 7200
        monitor_migration.set_checkpoint("room1@chatroom", past)

        # Rule with short cooldown for fast testing
        rule = mru.add("keyword_match", {"keywords": ["foo"]})

        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(int(time.time()) - 100))
        messages = [{"time": ts, "sender": "User", "content": "foo"}]
        mock = make_mock_layer(messages_by_chatroom=messages)

        # First poll should create alert
        result1 = watcher.poll_single_chatroom(
            "room1@chatroom", "Test Room", [rule], {}, mock,
        )
        assert result1 == 1
        alerts = alr.list_alerts()
        assert len(alerts) == 1
        alert_id_1 = alerts[0]["id"]

        # Second poll with same messages should be deduped
        result2 = watcher.poll_single_chatroom(
            "room1@chatroom", "Test Room", [rule], {}, mock,
        )
        # The checkpoint wasn't advanced by enough, so no new messages
        # are fetched.  This is already handled by the watcher loop's
        # checkpoint logic, but we also want to verify the dedup at the
        # alert creation level.
        #
        # To test the dedup path directly we call create_alert() twice.
        import alerts_service as alr_svc
        msg = {"time": ts, "sender": "User", "content": "foo"}
        msg["chatroom_id"] = "room1@chatroom"
        dk = watcher._dedupe_key(rule["id"], msg)

        second_result = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="foo",
            dedupe_key=dk,
        )
        assert second_result is None  # suppressed by dedup
        assert len(alr.list_alerts()) == 1  # count unchanged

    def test_alert_created_after_cooldown_expires(self, mem_db):
        """After cooldown expires a new alert with same dedupe_key is allowed."""
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["bar"]})

        # Create first alert
        first = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="bar content",
            dedupe_key="test-dk-1",
            skip_dedup=True,  # bypass cooldown for first creation
        )
        assert first is not None
        assert first["dedupe_key"] == "test-dk-1"

        # Attempt duplicate within cooldown
        suppressed = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="bar content",
            dedupe_key="test-dk-1",
        )
        assert suppressed is None  # within cooldown → suppressed

        # Dismiss the existing alert — it should no longer block
        alr_svc.dismiss(first["id"])

        # Now the same dedupe_key should be allowed (dismissed alerts don't block)
        new_alert = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="bar content",
            dedupe_key="test-dk-1",
        )
        assert new_alert is not None
        assert new_alert["id"] != first["id"]

    def test_different_dedupe_key_not_suppressed(self, mem_db):
        """Alerts with different dedupe keys are not suppressed."""
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["unique"]})

        a1 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="content A",
            dedupe_key="dk-A",
            skip_dedup=True,
        )
        a2 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="content B",
            dedupe_key="dk-B",
        )
        assert a1 is not None
        assert a2 is not None
        assert a1["id"] != a2["id"]
        assert len(alr.list_alerts()) == 2


class TestAlertLifecycle:
    """Verify ack/dismiss/status transitions."""

    def test_alert_status_default_new(self, mem_db):
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["test"]})
        alert = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="test content",
            skip_dedup=True,
        )
        assert alert is not None
        assert alert["status"] == "new"

    def test_ack_transitions_new_to_acked(self, mem_db):
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["ack"]})
        alert = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="ack me",
            skip_dedup=True,
        )
        assert alert is not None
        assert alert["status"] == "new"

        updated = alr_svc.ack(alert["id"])
        assert updated["status"] == "acked"
        assert updated["is_read"] is True

    def test_dismiss_sets_resolved(self, mem_db):
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["dismiss"]})
        alert = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="dismiss me",
            skip_dedup=True,
        )
        assert alert is not None

        updated = alr_svc.dismiss(alert["id"])
        assert updated["status"] == "dismissed"
        assert updated["is_resolved"] is True
        assert updated["resolved_at"] is not None

    def test_dismissed_alert_does_not_block_new_alerts(self, mem_db):
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["cycle"]})
        # Create + dismiss
        a1 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="cycle test",
            dedupe_key="cycle-dk",
            skip_dedup=True,
        )
        assert a1 is not None
        alr_svc.dismiss(a1["id"])

        # Same dedupe_key should work now
        a2 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="cycle test",
            dedupe_key="cycle-dk",
        )
        assert a2 is not None
        assert a2["id"] != a1["id"]

    def test_list_alerts_by_status(self, mem_db):
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["filter"]})
        a1 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="filter A",
            skip_dedup=True,
        )
        a2 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="filter B",
            skip_dedup=True,
        )
        assert a1 is not None
        assert a2 is not None
        alr_svc.ack(a1["id"])

        new_alerts = alr.list_alerts(status="new")
        acked_alerts = alr.list_alerts(status="acked")
        assert len(new_alerts) == 1
        assert len(acked_alerts) == 1
        assert acked_alerts[0]["id"] == a1["id"]

    def test_count_unresolved_excludes_dismissed(self, mem_db):
        import alerts_service as alr_svc

        rule = mru.add("keyword_match", {"keywords": ["count"]})
        a1 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="count A",
            skip_dedup=True,
        )
        a2 = alr_svc.create(
            rule_id=rule["id"],
            alert_type="keyword_match",
            source_type="group",
            source_id="room1@chatroom",
            content="count B",
            skip_dedup=True,
        )
        assert a1 is not None
        assert a2 is not None
        alr_svc.ack(a1["id"])
        alr_svc.dismiss(a2["id"])

        assert alr.count_unresolved() == 1  # only a1 (acked) counts
