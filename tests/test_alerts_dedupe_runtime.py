#!/usr/bin/env python3
"""Runtime-oriented tests for alert dedupe behavior.

Focus:
- repeated events with the same dedupe_key are suppressed while an active
  alert exists within cooldown
- acked alerts still participate in dedupe suppression
- dismissed alerts do NOT block a new alert from being created
"""

from __future__ import annotations

import os
import sqlite3
import sys
from contextlib import contextmanager

import pytest


_SRC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

import alerts_service as alr
import monitor_migration
import monitor_rules_service as mru


@pytest.fixture()
def mem_db(monkeypatch):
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
    monkeypatch.setattr(mru, "_connect", fake_connect)
    monkeypatch.setattr(alr, "_connect", fake_connect)

    monitor_migration.migrate()
    yield conn
    conn.close()


def _seed_rule() -> int:
    rule = mru.add(
        "keyword_match",
        {"keywords": ["urgent"], "severity": "high", "cooldown_seconds": 3600},
    )
    return rule["id"]


def test_repeated_event_is_suppressed_while_new_alert_is_active(mem_db):
    rule_id = _seed_rule()

    first = alr.create(
        rule_id=rule_id,
        alert_type="keyword_match",
        source_type="group",
        source_id="room-1",
        source_name="Alpha Room",
        content="urgent pricing issue",
        sender_id="wxid-a",
        sender_name="Alice",
        dedupe_key="repeat-1",
    )
    assert first is not None

    duplicate = alr.create(
        rule_id=rule_id,
        alert_type="keyword_match",
        source_type="group",
        source_id="room-1",
        source_name="Alpha Room",
        content="urgent pricing issue",
        sender_id="wxid-a",
        sender_name="Alice",
        dedupe_key="repeat-1",
    )
    assert duplicate is None

    rows = alr.list_alerts(rule_id=rule_id)
    assert len(rows) == 1
    assert rows[0]["status"] == "new"


def test_repeated_event_is_suppressed_while_acked_alert_is_active(mem_db):
    rule_id = _seed_rule()

    created = alr.create(
        rule_id=rule_id,
        alert_type="keyword_match",
        source_type="private",
        source_id="contact-1",
        source_name="VIP Contact",
        content="urgent follow-up",
        dedupe_key="repeat-acked",
    )
    assert created is not None

    alr.ack(created["id"])

    duplicate = alr.create(
        rule_id=rule_id,
        alert_type="keyword_match",
        source_type="private",
        source_id="contact-1",
        source_name="VIP Contact",
        content="urgent follow-up",
        dedupe_key="repeat-acked",
    )
    assert duplicate is None

    rows = alr.list_alerts(rule_id=rule_id)
    assert len(rows) == 1
    assert rows[0]["status"] == "acked"


def test_dismissed_duplicate_does_not_block_new_alert(mem_db):
    rule_id = _seed_rule()

    created = alr.create(
        rule_id=rule_id,
        alert_type="keyword_match",
        source_type="group",
        source_id="room-2",
        source_name="Zulu Room",
        content="operator dismissed earlier occurrence",
        dedupe_key="repeat-dismissed",
    )
    assert created is not None

    dismissed = alr.dismiss(created["id"])
    assert dismissed["status"] == "dismissed"

    recreated = alr.create(
        rule_id=rule_id,
        alert_type="keyword_match",
        source_type="group",
        source_id="room-2",
        source_name="Zulu Room",
        content="operator dismissed earlier occurrence",
        dedupe_key="repeat-dismissed",
    )
    assert recreated is not None
    assert recreated["id"] != created["id"]

    rows = alr.list_alerts(rule_id=rule_id)
    statuses = [row["status"] for row in rows]
    assert statuses.count("dismissed") == 1
    assert statuses.count("new") == 1
