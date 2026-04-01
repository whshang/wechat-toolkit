#!/usr/bin/env python3
"""
Tests for macOS local notifications (M2-4).

Verifies:
  - Notification is sent for a sample alert on macOS.
  - Graceful fallback when disabled via WECHAT_NOTIFY env var.
  - Graceful fallback on non-macOS platforms.
  - Content is truncated to _SNIPPET_LEN.
"""

from __future__ import annotations

import os
import sqlite3
import sys
from unittest.mock import MagicMock, patch

import pytest

_SRC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

import monitor_migration
import monitor_rules_service as mru
import alerts_service as alr


# ──────────────────────────────────────────────────────────────
# Shared fixture: in-memory DB

@pytest.fixture()
def mem_db(monkeypatch):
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

    monitor_migration.migrate()
    yield conn
    conn.close()


def make_sample_alert(mem_db):
    rule = mru.add("keyword_match", {"keywords": ["pricing"]})
    alert = alr.create(
        rule_id=rule["id"],
        alert_type="keyword_match",
        source_type="group",
        source_id="room1@chatroom",
        source_name="Test Room",
        content="What is the pricing plan for enterprise?",
        sender_name="Alice",
        skip_dedup=True,
    )
    assert alert is not None
    return alert


class TestIsMacos:
    def test_true_on_darwin(self):
        with patch.object(alr, "platform") as fake:
            fake.system.return_value = "Darwin"
            assert alr._is_macos() is True

    def test_false_on_linux(self):
        with patch.object(alr, "platform") as fake:
            fake.system.return_value = "Linux"
            assert alr._is_macos() is False


class TestBuildRaiseCmd:
    def test_default(self):
        cmd = alr._build_raise_cmd()
        assert "Terminal" in cmd

    def test_with_pid(self):
        cmd = alr._build_raise_cmd(tui_app_pid=12345)
        assert "12345" in cmd
        assert "Terminal" in cmd


class TestNotificationDisabled:
    def test_env_zero(self, mem_db):
        alert = make_sample_alert(mem_db)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "0"}):
            assert alr.send_notification(alert) is False

    def test_env_false(self, mem_db):
        alert = make_sample_alert(mem_db)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "false"}):
            assert alr.send_notification(alert) is False

    def test_env_off(self, mem_db):
        alert = make_sample_alert(mem_db)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "off"}):
            assert alr.send_notification(alert) is False

    def test_non_macos(self, mem_db):
        alert = make_sample_alert(mem_db)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=False):
            assert alr.send_notification(alert) is False


class TestNotificationSuccess:
    def test_sent_on_macos(self, mem_db):
        alert = make_sample_alert(mem_db)
        mock_run = MagicMock(returncode=0)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", return_value=mock_run) as pr:
            assert alr.send_notification(alert) is True
            pr.assert_called_once()
            script = pr.call_args[0][0][2]
            assert "pricing plan" in script

    def test_content_truncated(self, mem_db):
        alert = make_sample_alert(mem_db)
        alert["content"] = "x" * 200
        mock_run = MagicMock(returncode=0)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", return_value=mock_run) as pr:
            alr.send_notification(alert)
            script = pr.call_args[0][0][2]
            assert len(script) < 400

    def test_uses_rule_name(self, mem_db):
        alert = make_sample_alert(mem_db)
        mock_run = MagicMock(returncode=0)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", return_value=mock_run) as pr:
            alr.send_notification(alert, rule_name="Price Alert")
            script = pr.call_args[0][0][2]
            assert "Price Alert" in script

    def test_special_chars_escaped(self, mem_db):
        alert = make_sample_alert(mem_db)
        alert["content"] = 'Message with "double quotes" and <special> chars'
        mock_run = MagicMock(returncode=0)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", return_value=mock_run):
            assert alr.send_notification(alert) is True


class TestNotificationFallback:
    def test_osascript_not_found(self, mem_db):
        alert = make_sample_alert(mem_db)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", side_effect=FileNotFoundError):
            assert alr.send_notification(alert) is False

    def test_osascript_timeout(self, mem_db):
        import subprocess as sp
        alert = make_sample_alert(mem_db)
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", side_effect=sp.TimeoutExpired("osascript", 5)):
            assert alr.send_notification(alert) is False

    def test_osascript_error_code(self, mem_db):
        alert = make_sample_alert(mem_db)
        mock_run = MagicMock()
        mock_run.returncode = 1
        mock_run.stderr = "error"
        with patch.dict(os.environ, {"WECHAT_NOTIFY": "1"}, clear=False), \
             patch.object(alr, "_is_macos", return_value=True), \
             patch("alerts_service.subprocess.run", return_value=mock_run):
            assert alr.send_notification(alert) is False
