#!/usr/bin/env python3
"""
Monitor Rules CRUD Service

Manages monitor_rules stored in the local metadata SQLite database.
Decoupled from the TUI so that both the watcher loop and the future
Desktop App can reuse this service.

Five rule types are supported:

  keyword_match       - Fire when message content matches one or more keywords.
  sender_match        - Fire when the sender wxid/remark matches a whitelist.
  group_match         - Fire when a message comes from a specific chatroom.
  moments_topic       - Fire when a Moments XML description matches topic keywords.
  no_reply_timeout    - Fire when no reply arrives within a time window (config).
  repeated_question   - Fire when the same user repeats a question pattern.

Each rule's *config* is a JSON object whose structure depends on the rule type.
See VALIDATOR_BY_TYPE below for the expected schemas.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import TypedDict

from monitor_migration import migrate, _connect

# ──────────────────────────────────────────────────────────────
# Constants ───────────────────────────────────────────────────

VALID_RULE_TYPES = (
    "keyword_match",
    "sender_match",
    "group_match",
    "moments_topic",
    "no_reply_timeout",
    "repeated_question",
)

# Rule-type specific config validation helpers.
# Each receives a parsed JSON dict and raises ValueError if invalid.


def _validate_keyword_match(cfg: dict) -> None:
    if not isinstance(cfg.get("keywords"), list) or not cfg["keywords"]:
        raise ValueError("keyword_match config requires a non-empty 'keywords' list")
    # Optional: case_sensitive (bool), scope (str: 'all'|'group'|'private')


def _validate_sender_match(cfg: dict) -> None:
    if not isinstance(cfg.get("senders"), list) or not cfg["senders"]:
        raise ValueError("sender_match config requires a non-empty 'senders' list")
    # senders is a list of wxid strings or remark patterns.


def _validate_group_match(cfg: dict) -> None:
    if not isinstance(cfg.get("group_ids"), list) or not cfg["group_ids"]:
        raise ValueError("group_match config requires a non-empty 'group_ids' list")


def _validate_moments_topic(cfg: dict) -> None:
    if not isinstance(cfg.get("topics"), list) or not cfg["topics"]:
        raise ValueError("moments_topic config requires a non-empty 'topics' list")


def _validate_no_reply_timeout(cfg: dict) -> None:
    timeout = cfg.get("timeout_seconds")
    if not isinstance(timeout, (int, float)) or timeout <= 0:
        raise ValueError("no_reply_timeout config requires a positive 'timeout_seconds' number")
    # Optional: 'scope' to restrict to specific senders/groups.


def _validate_repeated_question(cfg: dict) -> None:
    window = cfg.get("window_seconds")
    count = cfg.get("min_occurrences")
    if not isinstance(window, (int, float)) or window <= 0:
        raise ValueError("repeated_question config requires a positive 'window_seconds' number")
    if not isinstance(count, int) or count < 2:
        raise ValueError("repeated_question config requires 'min_occurrences' >= 2")


VALIDATOR_BY_TYPE: dict[str, callable] = {
    "keyword_match": _validate_keyword_match,
    "sender_match": _validate_sender_match,
    "group_match": _validate_group_match,
    "moments_topic": _validate_moments_topic,
    "no_reply_timeout": _validate_no_reply_timeout,
    "repeated_question": _validate_repeated_question,
}

# ──────────────────────────────────────────────────────────────
# Typed dicts ─────────────────────────────────────────────────


class MonitorRule(TypedDict, total=False):
    id: int
    type: str
    config: dict
    enabled: bool
    match_count: int
    last_triggered_at: str | None
    created_at: str
    updated_at: str


class MonitorRuleRow(TypedDict, total=False):
    id: int
    type: str
    config: str
    enabled: int
    match_count: int
    last_triggered_at: str | None
    created_at: str
    updated_at: str


# ──────────────────────────────────────────────────────────────
# Internal helpers ─────────────────────────────────────────────

def _ensure_migrated() -> None:
    """Run migration if not already applied."""
    migrate()


def _row_to_rule(row: dict) -> MonitorRule:
    """Convert a raw DB row (with config as JSON string) to a MonitorRule dict."""
    return MonitorRule(
        id=row["id"],
        type=row["type"],
        config=json.loads(row["config"]),
        enabled=bool(row["enabled"]),
        match_count=row["match_count"],
        last_triggered_at=row["last_triggered_at"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _validate_config(rule_type: str, config: dict | str) -> str:
    """Validate *config* for the given *rule_type*, return JSON string.

    Raises:
        ValueError: if rule_type is unknown or config is invalid.
    """
    if rule_type not in VALID_RULE_TYPES:
        raise ValueError(
            f"Unknown rule type: {rule_type!r}. Must be one of {VALID_RULE_TYPES}"
        )
    if isinstance(config, str):
        parsed: dict = json.loads(config)
    else:
        parsed = config
    VALIDATOR_BY_TYPE[rule_type](parsed)
    return json.dumps(parsed, ensure_ascii=False, sort_keys=True)


# ──────────────────────────────────────────────────────────────
# CRUD ────────────────────────────────────────────────────────


def add(rule_type: str, config: dict | str) -> MonitorRule:
    """Create a new monitor rule and return it.

    Args:
        rule_type: One of the VALID_RULE_TYPES.
        config:    Type-specific configuration dict (or JSON string).

    Raises:
        ValueError: if rule_type or config is invalid.
    """
    _ensure_migrated()
    config_json = _validate_config(rule_type, config)

    with _connect() as conn:
        cursor = conn.execute(
            "INSERT INTO monitor_rules (type, config) VALUES (?, ?);",
            (rule_type, config_json),
        )
        rule_id = cursor.lastrowid

    return get(rule_id)


def get(rule_id: int) -> MonitorRule:
    """Fetch a single rule by id.

    Raises:
        KeyError: if the rule does not exist.
    """
    _ensure_migrated()
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM monitor_rules WHERE id = ?;", (rule_id,)
        ).fetchone()
    if row is None:
        raise KeyError(f"Rule not found: id={rule_id}")
    return _row_to_rule(dict(row))


def edit(rule_id: int, rule_type: str | None = None, config: dict | str | None = None) -> MonitorRule:
    """Edit an existing rule.

    Only the provided keyword arguments are updated; omitted fields stay
    as-is.  If *config* is provided it is validated against *rule_type*
    (or the rule's existing type when *rule_type* is not supplied).

    Raises:
        KeyError: if the rule does not exist.
        ValueError: if the new config is invalid.
    """
    _ensure_migrated()
    existing = get(rule_id)  # will raise KeyError if missing

    updates: list[str] = []
    params: list = []

    final_type = rule_type or existing["type"]

    if rule_type is not None:
        updates.append("type = ?")
        params.append(rule_type)
        if config is not None:
            config_json = _validate_config(rule_type, config)
            updates.append("config = ?")
            params.append(config_json)
        # If only type changed but config remains, config may still be
        # valid under the old validator.  We re-validate it against the
        # new type.
        elif rule_type != existing["type"]:
            config_json = _validate_config(rule_type, existing["config"])
            if config_json != json.dumps(existing["config"], ensure_ascii=False, sort_keys=True):
                updates.append("config = ?")
                params.append(config_json)
    elif config is not None:
        config_json = _validate_config(final_type, config)
        updates.append("config = ?")
        params.append(config_json)

    if not updates:
        return existing

    updates.append("updated_at = datetime('now')")
    params.append(rule_id)

    with _connect() as conn:
        conn.execute(
            f"UPDATE monitor_rules SET {', '.join(updates)} WHERE id = ?;",
            params,
        )

    return get(rule_id)


def delete(rule_id: int) -> None:
    """Delete a rule by id.

    Raises:
        KeyError: if the rule does not exist.
    """
    _ensure_migrated()
    with _connect() as conn:
        cursor = conn.execute(
            "DELETE FROM monitor_rules WHERE id = ?;", (rule_id,)
        )
    if cursor.rowcount == 0:
        raise KeyError(f"Rule not found: id={rule_id}")


def toggle(rule_id: int, enabled: bool) -> MonitorRule:
    """Toggle a rule's enabled flag.

    Raises:
        KeyError: if the rule does not exist.
    """
    _ensure_migrated()
    _ = get(rule_id)  # ensures rule exists
    int_enabled = 1 if enabled else 0

    with _connect() as conn:
        conn.execute(
            "UPDATE monitor_rules SET enabled = ?, updated_at = datetime('now') "
            "WHERE id = ?;",
            (int_enabled, rule_id),
        )

    return get(rule_id)


def list_rules(
    rule_type: str | None = None,
    enabled_only: bool = False,
) -> list[MonitorRule]:
    """List rules with optional filters.

    Args:
        rule_type:     If provided, only return rules of this type.
        enabled_only:  If True, exclude disabled rules.
    """
    _ensure_migrated()
    conditions: list[str] = []
    params: list = []

    if rule_type is not None:
        conditions.append("type = ?")
        params.append(rule_type)
    if enabled_only:
        conditions.append("enabled = 1")

    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    with _connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM monitor_rules{where} ORDER BY created_at DESC;", params
        ).fetchall()

    return [_row_to_rule(dict(r)) for r in rows]


def increment_match_count(rule_id: int, triggered_at: str | None = None) -> MonitorRule:
    """Bump match_count and optionally update last_triggered_at.

    Called by the watcher loop each time a rule fires.

    Raises:
        KeyError: if the rule does not exist.
    """
    _ensure_migrated()
    _ = get(rule_id)  # ensure exists
    with _connect() as conn:
        if triggered_at:
            conn.execute(
                "UPDATE monitor_rules "
                "SET match_count = match_count + 1, last_triggered_at = ?, updated_at = datetime('now') "
                "WHERE id = ?;",
                (triggered_at, rule_id),
            )
        else:
            conn.execute(
                "UPDATE monitor_rules "
                "SET match_count = match_count + 1, updated_at = datetime('now') "
                "WHERE id = ?;",
                (rule_id,),
            )
    return get(rule_id)


def reset_match_count(rule_id: int) -> MonitorRule:
    """Reset match_count to 0 (e.g. after an operator reviews alerts).

    Raises:
        KeyError: if the rule does not exist.
    """
    _ensure_migrated()
    _ = get(rule_id)
    with _connect() as conn:
        conn.execute(
            "UPDATE monitor_rules "
            "SET match_count = 0, updated_at = datetime('now') "
            "WHERE id = ?;",
            (rule_id,),
        )
    return get(rule_id)
