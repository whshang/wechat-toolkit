#!/usr/bin/env python3
"""
Tests for the Monitor Rules CRUD service.

All tests use an in-memory SQLite database so they do not touch the
caller's real metadata.db.  We temporarily monkey-patch the
_monitor_migration._connect  function so the service uses our in-memory
connection.
"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
from contextlib import contextmanager

import pytest

# Add src/ to sys.path so we can import the modules.
_SRC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

import monitor_migration
import monitor_rules_service as svc


@pytest.fixture()
def in_memory_db(monkeypatch):
    """Replace _connect in both modules with an in-memory connection."""
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.row_factory = sqlite3.Row

    @contextmanager
    def fake_connect():
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise

    monkeypatch.setattr(monitor_migration, "_connect", fake_connect)
    monkeypatch.setattr(svc, "_connect", fake_connect)

    monitor_migration.migrate()
    yield conn

    conn.close()


class TestAdd:
    def test_add_keyword_match(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["pricing", "budget"]})
        assert rule["id"] is not None
        assert rule["type"] == "keyword_match"
        assert rule["config"] == {"keywords": ["pricing", "budget"]}
        assert rule["enabled"] is True
        assert rule["match_count"] == 0
        assert rule["last_triggered_at"] is None

    def test_add_sender_match(self, in_memory_db):
        rule = svc.add("sender_match", {"senders": ["wxid_abc", "wxid_def"]})
        assert rule["type"] == "sender_match"

    def test_add_group_match(self, in_memory_db):
        rule = svc.add("group_match", {"group_ids": ["chatroom_123@chatroom"]})
        assert rule["type"] == "group_match"

    def test_add_moments_topic(self, in_memory_db):
        rule = svc.add("moments_topic", {"topics": ["AI", "hiring"]})
        assert rule["type"] == "moments_topic"

    def test_add_no_reply_timeout(self, in_memory_db):
        rule = svc.add("no_reply_timeout", {"timeout_seconds": 86400})
        assert rule["type"] == "no_reply_timeout"

    def test_add_repeated_question(self, in_memory_db):
        rule = svc.add("repeated_question", {"window_seconds": 3600, "min_occurrences": 3})
        assert rule["type"] == "repeated_question"

    def test_add_rejects_invalid_type(self, in_memory_db):
        with pytest.raises(ValueError, match="Unknown rule type"):
            svc.add("bogus_type", {})

    def test_add_rejects_invalid_keyword_config(self, in_memory_db):
        with pytest.raises(ValueError, match="non-empty"):
            svc.add("keyword_match", {"keywords": []})

    def test_add_rejects_invalid_timeout_config(self, in_memory_db):
        with pytest.raises(ValueError, match="positive"):
            svc.add("no_reply_timeout", {"timeout_seconds": -10})

    def test_add_accepts_json_string_config(self, in_memory_db):
        cfg_str = json.dumps({"keywords": ["hello"]})
        rule = svc.add("keyword_match", cfg_str)
        assert rule["config"] == {"keywords": ["hello"]}


class TestGet:
    def test_get_existing(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["test"]})
        fetched = svc.get(rule["id"])
        assert fetched == rule

    def test_get_missing_raises_key_error(self, in_memory_db):
        with pytest.raises(KeyError):
            svc.get(9999)


class TestEdit:
    def test_edit_config_only(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["old"]})
        updated = svc.edit(rule["id"], config={"keywords": ["new", "better"]})
        assert updated["config"] == {"keywords": ["new", "better"]}
        # Timestamps may match if edit happens in same second as creation;
        # we verify the updated_at field is set instead.
        assert updated["updated_at"] is not None

    def test_edit_type_and_config(self, in_memory_db):
        rule = svc.add("sender_match", {"senders": ["wxid_abc"]})
        updated = svc.edit(rule["id"], rule_type="group_match", config={"group_ids": ["room1"]})
        assert updated["type"] == "group_match"

    def test_edit_missing_raises_key_error(self, in_memory_db):
        with pytest.raises(KeyError):
            svc.edit(9999, config={"keywords": ["x"]})

    def test_edit_invalid_config_raises(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["ok"]})
        with pytest.raises(ValueError):
            svc.edit(rule["id"], config={"keywords": []})


class TestDelete:
    def test_delete_existing(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        svc.delete(rule["id"])
        with pytest.raises(KeyError):
            svc.get(rule["id"])

    def test_delete_missing_raises_key_error(self, in_memory_db):
        with pytest.raises(KeyError):
            svc.delete(9999)


class TestToggle:
    def test_toggle_off(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        assert rule["enabled"] is True
        toggled = svc.toggle(rule["id"], enabled=False)
        assert toggled["enabled"] is False

    def test_toggle_on(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        svc.toggle(rule["id"], enabled=False)
        toggled = svc.toggle(rule["id"], enabled=True)
        assert toggled["enabled"] is True

    def test_toggle_missing_raises(self, in_memory_db):
        with pytest.raises(KeyError):
            svc.toggle(9999, enabled=False)


class TestListRules:
    def test_list_empty(self, in_memory_db):
        assert svc.list_rules() == []

    def test_list_all(self, in_memory_db):
        svc.add("keyword_match", {"keywords": ["a"]})
        svc.add("sender_match", {"senders": ["wxid_1"]})
        rules = svc.list_rules()
        assert len(rules) == 2

    def test_list_by_type(self, in_memory_db):
        svc.add("keyword_match", {"keywords": ["a"]})
        svc.add("sender_match", {"senders": ["wxid_1"]})
        rules = svc.list_rules(rule_type="keyword_match")
        assert len(rules) == 1
        assert rules[0]["type"] == "keyword_match"

    def test_list_enabled_only(self, in_memory_db):
        r1 = svc.add("keyword_match", {"keywords": ["a"]})
        r2 = svc.add("keyword_match", {"keywords": ["b"]})
        svc.toggle(r2["id"], enabled=False)
        rules = svc.list_rules(enabled_only=True)
        assert len(rules) == 1
        assert rules[0]["id"] == r1["id"]


class TestIncrementMatchCount:
    def test_increment_no_timestamp(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        updated = svc.increment_match_count(rule["id"])
        assert updated["match_count"] == 1
        assert updated["last_triggered_at"] is None

    def test_increment_with_timestamp(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        ts = "2026-04-01 12:00:00"
        updated = svc.increment_match_count(rule["id"], triggered_at=ts)
        assert updated["match_count"] == 1
        assert updated["last_triggered_at"] == ts

    def test_increment_multiple_times(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        svc.increment_match_count(rule["id"])
        svc.increment_match_count(rule["id"])
        svc.increment_match_count(rule["id"])
        updated = svc.get(rule["id"])
        assert updated["match_count"] == 3



class TestResetMatchCount:
    def test_reset(self, in_memory_db):
        rule = svc.add("keyword_match", {"keywords": ["x"]})
        svc.increment_match_count(rule["id"])
        svc.increment_match_count(rule["id"])
        updated = svc.reset_match_count(rule["id"])
        assert updated["match_count"] == 0

    def test_reset_missing_raises(self, in_memory_db):
        with pytest.raises(KeyError):
            svc.reset_match_count(9999)
