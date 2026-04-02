#!/usr/bin/env python3
"""
Monitor Rule Database Migration

Creates and manages SQLite schema for the monitoring subsystem.
Stored in the same DATA_DIR as wechat-toolkit configuration,
in a separate unencrypted ``metadata.db`` file so the watcher loop,
TUI, and future Desktop App can all read/write rules without
touching WeChat's SQLCipher databases.

Schema history:
  v1 - monitor_rules table
  v2 - alerts + checkpoints tables (M2-2 polling watcher)
  v3 - status + severity columns on alerts (M2-3)
"""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager

from wechat_keys import DATA_DIR

# ──────────────────────────────────────────────────────────────
# Schema version ───────────────────────────────────────────────
# Bump this whenever a migration is added.
CURRENT_SCHEMA_VERSION = 3


# ──────────────────────────────────────────────────────────────
# Checkpoint helpers (used by the watcher loop) ────────────────

def get_checkpoint(chatroom_id: str) -> int | None:
    """Read the last checkpoint timestamp for a group chatroom."""
    migrate()
    with _connect() as conn:
        return _get_checkpoint(conn, chatroom_id)


def set_checkpoint(chatroom_id: str, ts: int) -> None:
    """Persist a new checkpoint for *chatroom_id*.  *ts* is a unix epoch."""
    migrate()
    with _connect() as conn:
        _set_checkpoint(conn, chatroom_id, ts)


def _get_checkpoint(conn: sqlite3.Connection, chatroom_id: str) -> int | None:
    """Return the last checkpoint (unix epoch) for *chatroom_id*, or None."""
    row = conn.execute(
        "SELECT last_check_time FROM checkpoints WHERE chatroom_id = ?;",
        (chatroom_id,),
    ).fetchone()
    return row[0] if row else None


def _set_checkpoint(conn: sqlite3.Connection, chatroom_id: str, ts: int) -> None:
    """Insert or update the checkpoint for *chatroom_id*."""
    conn.execute(
        "INSERT INTO checkpoints (chatroom_id, last_check_time) "
        "VALUES (?, ?) ON CONFLICT(chatroom_id) DO UPDATE "
        "SET last_check_time = excluded.last_check_time;",
        (chatroom_id, ts),
    )


# ──────────────────────────────────────────────────────────────
# Connection helpers ───────────────────────────────────────────

def _db_path() -> str:
    """Absolute path to the metadata database."""
    override = os.environ.get("WECHAT_TOOLKIT_METADATA_DB", "").strip()
    if override:
        return os.path.abspath(os.path.expanduser(override))
    return os.path.join(DATA_DIR, "metadata.db")


def _ensure_dir() -> None:
    os.makedirs(os.path.dirname(_db_path()), exist_ok=True)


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


# ──────────────────────────────────────────────────────────────
# Schema definitions ───────────────────────────────────────────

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

_ALERTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS alerts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id         INTEGER NOT NULL REFERENCES monitor_rules(id),
    alert_type      TEXT    NOT NULL,
    source_type     TEXT    NOT NULL CHECK(source_type IN ('group', 'private', 'moments')),
    source_id       TEXT    NOT NULL,
    source_name     TEXT,
    content         TEXT    NOT NULL,
    sender_id       TEXT,
    sender_name     TEXT,
    msg_create_time TEXT,
    dedupe_key      TEXT,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    is_read         INTEGER NOT NULL DEFAULT 0,
    is_resolved     INTEGER NOT NULL DEFAULT 0,
    resolved_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_alerts_rule_id     ON alerts(rule_id);
CREATE INDEX IF NOT EXISTS idx_alerts_created     ON alerts(created_at);
CREATE INDEX IF NOT EXISTS idx_alerts_unresolved  ON alerts(is_resolved)
    WHERE is_resolved = 0;
CREATE INDEX IF NOT EXISTS idx_alerts_dedupe      ON alerts(dedupe_key);
"""

_CHECKPOINTS_SCHEMA = """
CREATE TABLE IF NOT EXISTS checkpoints (
    chatroom_id     TEXT PRIMARY KEY,
    last_check_time INTEGER NOT NULL DEFAULT 0
);
"""

_SCHEMA_VERSION_TABLE = """
CREATE TABLE IF NOT EXISTS _schema_version (
    version     INTEGER PRIMARY KEY,
    applied_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
"""


# ──────────────────────────────────────────────────────────────
# Migration functions ──────────────────────────────────────────

def migrate(version: int | None = None) -> None:
    """Apply all pending migrations up to *version* (defaults to CURRENT_SCHEMA_VERSION).

    Idempotent: calling ``migrate()`` multiple times is safe.
    """
    target = version or CURRENT_SCHEMA_VERSION

    with _connect() as conn:
        conn.execute(_SCHEMA_VERSION_TABLE)

        last = (
            conn.execute("SELECT MAX(version) FROM _schema_version;").fetchone()[0]
        ) or 0

        if last >= target:
            return

        for v in range(last + 1, target + 1):
            if v == 1:
                _apply_v1(conn)
            elif v == 2:
                _apply_v2(conn)
            elif v == 3:
                _apply_v3(conn)

        conn.execute(
            "INSERT INTO _schema_version (version) VALUES (?);",
            (target,),
        )


def _apply_v1(conn: sqlite3.Connection) -> None:
    """Initial schema: monitor_rules table."""
    conn.executescript(_MONITOR_RULES_SCHEMA)


def _apply_v2(conn: sqlite3.Connection) -> None:
    """M2-2: alerts + checkpoints tables for the polling watcher loop."""
    conn.executescript(_ALERTS_SCHEMA)
    conn.executescript(_CHECKPOINTS_SCHEMA)


def _apply_v3(conn: sqlite3.Connection) -> None:
    """M2-3: Add status and severity columns to alerts table."""
    # Add status column (new/acked/dismissed), default 'new'
    try:
        conn.execute("ALTER TABLE alerts ADD COLUMN status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'acked', 'dismissed'));")
    except Exception:
        pass  # column may already exist if migration already ran partially
    # Add severity column (low/medium/high/critical), default 'medium'
    try:
        conn.execute("ALTER TABLE alerts ADD COLUMN severity TEXT NOT NULL DEFAULT 'medium' CHECK(severity IN ('low', 'medium', 'high', 'critical'));")
    except Exception:
        pass


# ──────────────────────────────────────────────────────────────
# Utility ──────────────────────────────────────────────────────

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
