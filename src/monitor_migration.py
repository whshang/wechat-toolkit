#!/usr/bin/env python3
"""
Monitor Rule Database Migration

Creates and manages SQLite schema for the monitoring subsystem.
Stored in the same DATA_DIR as wechat-toolkit configuration,
in a separate unencrypted `metadata.db` file so the watcher loop,
TUI, and future Desktop App can all read/write rules without
touching WeChat's SQLCipher databases.
"""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager

# Re-use the project-level data directory discovery logic
from wechat_keys import DATA_DIR


# Schema version: bump this whenever a migration is added
CURRENT_SCHEMA_VERSION = 1


def _db_path() -> str:
    """Absolute path to the metadata database."""
    return os.path.join(DATA_DIR, "metadata.db")


# ─── Connection helpers ────────────────────────────────────────────


def _ensure_dir() -> None:
    os.makedirs(DATA_DIR, exist_ok=True)


@contextmanager
def _connect() -> sqlite3.Connection:
    """Yield a connection with foreign keys enabled."""
    _ensure_dir()
    conn = sqlite3.connect(_db_path())
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ─── Schema ───────────────────────────────────────────────────────


_MONITOR_RULES_SCHEMA = """
CREATE TABLE IF NOT EXISTS monitor_rules (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    type            TEXT    NOT NULL CHECK(type IN (
                            'keyword_match',
                            'sender_match',
                            'group_match',
                            'moments_topic',
                            'no_reply_timeout',
                            'repeated_question'
                        )),
    config          TEXT    NOT NULL CHECK(json_valid(config)),
    enabled         INTEGER NOT NULL DEFAULT 1,
    match_count     INTEGER NOT NULL DEFAULT 0,
    last_triggered_at TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_monitor_rules_type_enabled
    ON monitor_rules (type, enabled);
"""

_SCHEMA_VERSION_TABLE = """
CREATE TABLE IF NOT EXISTS _schema_version (
    version     INTEGER PRIMARY KEY,
    applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


# ─── Migration functions ──────────────────────────────────────────


def migrate(version: int | None = None) -> None:
    """Apply all pending migrations up to *version* (defaults to CURRENT_SCHEMA_VERSION).

    Idempotent: calling `migrate()` multiple times is safe.
    """
    target = version or CURRENT_SCHEMA_VERSION

    with _connect() as conn:
        conn.execute(_SCHEMA_VERSION_TABLE)

        last = (
            conn.execute("SELECT MAX(version) FROM _schema_version;").fetchone()[0]
        ) or 0

        if last >= target:
            return

        _apply_v1(conn)

        conn.execute(
            "INSERT INTO _schema_version (version) VALUES (?);",
            (target,),
        )


def _apply_v1(conn: sqlite3.Connection) -> None:
    """Create the monitor_rules table (initial schema)."""
    conn.executescript(_MONITOR_RULES_SCHEMA)


# ─── Utility ──────────────────────────────────────────────────────


def current_version() -> int:
    """Return the currently applied schema version, or 0 if no migration has run."""
    try:
        with _connect() as conn:
            row = conn.execute(
                "SELECT MAX(version) FROM _schema_version;"
            ).fetchone()
            return row[0] or 0
    except sqlite3.OperationalError:
        return 0


if __name__ == "__main__":
    migrate()
    ver = current_version()
    print(f"Migration complete \u2014 schema version: {ver}")
