#!/usr/bin/env python3
"""Tests for metadata.db path override behavior.

Verifies that Python storage runtime honors the same
``WECHAT_TOOLKIT_METADATA_DB`` override used by the TUI storage layer,
so alerts written by Python can be read by inbox code from the same DB.
"""

from __future__ import annotations

import os
import sqlite3
import sys


_SRC_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "src"))
if _SRC_DIR not in sys.path:
    sys.path.insert(0, _SRC_DIR)

import monitor_migration


def test_metadata_db_path_uses_env_override(tmp_path, monkeypatch):
    metadata_db = tmp_path / "custom" / "metadata.db"
    monkeypatch.setenv("WECHAT_TOOLKIT_METADATA_DB", str(metadata_db))

    monitor_migration.migrate()

    assert monitor_migration._db_path() == str(metadata_db)
    assert metadata_db.exists()

    conn = sqlite3.connect(str(metadata_db))
    try:
        version = conn.execute("SELECT MAX(version) FROM _schema_version").fetchone()[0]
    finally:
        conn.close()

    assert version == monitor_migration.CURRENT_SCHEMA_VERSION