#!/usr/bin/env python3
"""
WeChat DB - 查询模块
联系人解析、群查找、消息查询、搜索
"""
import os, re, time, hashlib

from wechat_keys import (
    get_db_base, get_key, sqlcipher_query, sanitize_sql_input,
    load_table_map, save_table_map, logger,
)

MSG_DEFAULT_LIMIT = 2000
SEARCH_DEFAULT_DAYS = 7


# ─── 联系人与群 ──────────────────────────────────────────────

def resolve_contacts(cache: dict) -> dict:
    """获取 wxid -> 昵称 映射"""
    db_base = get_db_base()
    key = get_key(cache, "contact/contact.db")
    if not key:
        return {}
    result = sqlcipher_query(
        os.path.join(db_base, "contact/contact.db"), key,
        "SELECT username, nick_name, remark FROM contact WHERE nick_name != '';"
    )
    contacts = {}
    for line in result.split("\n"):
        parts = line.split("|")
        if len(parts) >= 2:
            wxid = parts[0].strip()
            name = (parts[2].strip() if len(parts) >= 3 and parts[2].strip()
                    else parts[1].strip())
            if wxid and name:
                contacts[wxid] = name
    return contacts


def find_group(cache: dict, name_pattern: str) -> list:
    """按名称模糊搜索群（已防 SQL 注入）"""
    db_base = get_db_base()
    key = get_key(cache, "contact/contact.db")
    if not key:
        return []
    safe_pattern = sanitize_sql_input(name_pattern)
    result = sqlcipher_query(
        os.path.join(db_base, "contact/contact.db"), key,
        f"SELECT username, nick_name FROM contact "
        f"WHERE username LIKE '%@chatroom' AND nick_name LIKE '%{safe_pattern}%';"
    )
    groups = []
    for line in result.split("\n"):
        parts = line.split("|")
        if len(parts) >= 2 and "@chatroom" in parts[0]:
            groups.append((parts[0].strip(), parts[1].strip()))
    return groups


def list_groups(cache: dict) -> list:
    """列出所有群"""
    db_base = get_db_base()
    key = get_key(cache, "contact/contact.db")
    if not key:
        return []
    result = sqlcipher_query(
        os.path.join(db_base, "contact/contact.db"), key,
        "SELECT username, nick_name FROM contact "
        "WHERE username LIKE '%@chatroom' AND nick_name != '' ORDER BY nick_name;"
    )
    return [(p.split("|")[0].strip(), p.split("|")[1].strip())
            for p in result.split("\n") if "|" in p and "@chatroom" in p]


# ─── 消息查询 ───────────────────────────────────────────────

def _find_msg_table(chatroom_id: str) -> str:
    md5 = hashlib.md5(chatroom_id.encode()).hexdigest()
    return f"Msg_{md5}"


def _get_msg_dbs(cache: dict) -> list:
    """获取排序后的 message DB 列表（按文件大小降序）"""
    db_base = get_db_base()
    return sorted(
        [r for r in cache.keys()
         if r.startswith("message/message_") and r.endswith(".db")
         and "_fts" not in r and "_resource" not in r],
        key=lambda x: (os.path.getsize(os.path.join(db_base, x))
                        if os.path.exists(os.path.join(db_base, x)) else 0),
        reverse=True
    )


def _parse_message_row(ts: str, content: str, contacts: dict = None) -> dict | None:
    """Normalize a raw message row into readable text, filtering binary noise."""
    if not content or len(content) < 3:
        return None
    if content[0] in "(\x00\x01\x02" and len(content) < 50:
        return None
    if re.match(r'^\([\x00-\xff]{1,5}/', content):
        return None
    if content.count('\ufffd') > len(content) * 0.3:
        return None

    sender = ""
    msg = content
    if ":\u23ce" in content:
        parts = content.split(":\u23ce", 1)
        sender_id = parts[0].strip()
        if sender_id.startswith("wxid_") or sender_id.startswith("gh_"):
            sender = contacts.get(sender_id, sender_id) if contacts else sender_id
            msg = parts[1]
        elif len(sender_id) < 40 and not sender_id.startswith("http"):
            sender = sender_id
            msg = parts[1]

    msg = msg.replace("\u23ce", "\n").strip()
    if not msg or len(msg) < 2:
        return None
    if re.match(r'^[\[\u3010].+[\]\u3011]$', msg) and len(msg) < 10:
        return None

    return {"time": ts, "sender": sender, "content": msg}


def _find_db_for_table(cache: dict, table_name: str) -> tuple:
    """在所有 message_*.db 中查找包含指定表的数据库（带缓存）"""
    db_base = get_db_base()
    # 检查表映射缓存
    table_map = load_table_map()
    if table_name in table_map:
        rel = table_map[table_name]
        if rel in cache:
            return rel, cache[rel]

    for rel in _get_msg_dbs(cache):
        key = cache[rel]
        result = sqlcipher_query(
            os.path.join(db_base, rel), key,
            f"SELECT count(*) FROM sqlite_master WHERE name='{table_name}';"
        )
        if any(line.strip() == "1" for line in result.split("\n")):
            # 更新缓存
            table_map[table_name] = rel
            save_table_map(table_map)
            return rel, key
    return None, None


def get_messages(cache: dict, chatroom_id: str, days: int = 7,
                 contacts: dict = None, limit: int = MSG_DEFAULT_LIMIT) -> list:
    """获取群消息，自动过滤噪音，解析发送人。支持 limit 分页"""
    db_base = get_db_base()
    table = _find_msg_table(chatroom_id)
    since = int(time.time()) - days * 86400
    messages = []
    truncated = False

    for rel in _get_msg_dbs(cache):
        if truncated:
            break
        key = cache[rel]
        db_path = os.path.join(db_base, rel)
        # 检查表是否存在
        check = sqlcipher_query(db_path, key,
            f"SELECT count(*) FROM sqlite_master WHERE name='{table}';")
        if not any(l.strip() == "1" for l in check.split("\n")):
            continue

        remaining = limit - len(messages)
        result = sqlcipher_query(
            db_path, key,
            f".separator '|||DELIM|||'\n"
            f"SELECT datetime(create_time,'unixepoch','localtime'), "
            f"replace(replace(message_content, char(10), '\u23ce'), char(13), '') "
            f"FROM {table} WHERE create_time >= {since} "
            f"ORDER BY create_time ASC LIMIT {remaining + 100};",
            timeout=30
        )
        for line in result.split("\n"):
            if len(messages) >= limit:
                truncated = True
                break
            if "|||DELIM|||" not in line:
                continue
            parts = line.split("|||DELIM|||", 1)
            if len(parts) < 2:
                continue
            parsed = _parse_message_row(
                parts[0].strip(),
                parts[1].strip(),
                contacts=contacts,
            )
            if parsed:
                messages.append(parsed)

    if truncated:
        logger.info(f"消息已截断至 {limit} 条（共有更多消息）")
    return messages


def _classify_session(username: str) -> str:
    """根据 username 判断会话类型"""
    if username.endswith("@chatroom"):
        return "群聊"
    if username.startswith("gh_"):
        return "公众号"
    if username in ("weixin", "weixingzhushou", "newsapp", "newsvideo",
                    "filehelper", "floatbottle", "medianote",
                    "brandsessionholder", "brandservicesessionholder"):
        return "系统通知"
    if username.startswith("wxid_") or "@" in username or username[0].isupper():
        return "私聊"
    return "其他"


def get_recent_sessions(cache: dict, limit: int = 20,
                        contacts: dict = None) -> list:
    """获取最近会话，解析联系人名称并分类"""
    db_base = get_db_base()
    key = get_key(cache, "session/session.db")
    if not key:
        return []
    result = sqlcipher_query(
        os.path.join(db_base, "session/session.db"), key,
        f"SELECT datetime(last_timestamp, 'unixepoch', 'localtime'), "
        f"username, last_sender_display_name, substr(summary,1,80) "
        f"FROM SessionTable WHERE is_hidden=0 "
        f"ORDER BY sort_timestamp DESC LIMIT {limit};"
    )
    sessions = []
    for line in result.split("\n"):
        parts = line.split("|")
        if len(parts) >= 4:
            username = parts[1].strip()
            stype = _classify_session(username)
            display = (contacts.get(username, username)
                       if contacts else username)
            if display == username and parts[2].strip():
                display = parts[2].strip()
            sessions.append({
                "time": parts[0].strip(), "username": username,
                "display": display, "type": stype,
                "sender": parts[2].strip(), "summary": parts[3].strip()
            })
    return sessions


def search_messages(cache: dict, keyword: str, days: int = SEARCH_DEFAULT_DAYS,
                    contacts: dict = None, limit: int = 30) -> list:
    """全库关键词搜索，返回可读文本消息。"""
    db_base = get_db_base()
    safe_keyword = sanitize_sql_input(keyword)
    since = int(time.time()) - days * 86400
    results = []

    for rel in _get_msg_dbs(cache)[:6]:
        if len(results) >= limit:
            break
        key = cache[rel]
        tables_result = sqlcipher_query(
            os.path.join(db_base, rel), key,
            "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%';"
        )
        for tbl in tables_result.split("\n"):
            tbl = tbl.strip()
            if not tbl.startswith("Msg_"):
                continue
            result = sqlcipher_query(
                os.path.join(db_base, rel), key,
                f".separator '|||DELIM|||'\n"
                f"SELECT datetime(create_time,'unixepoch','localtime'), "
                f"replace(replace(message_content, char(10), '\u23ce'), char(13), '') "
                f"FROM {tbl} "
                f"WHERE create_time >= {since} "
                f"AND message_content LIKE '%{safe_keyword}%' "
                f"ORDER BY create_time DESC LIMIT {limit};",
                timeout=15
            )
            for line in result.split("\n"):
                if len(results) >= limit:
                    break
                if "|||DELIM|||" not in line:
                    continue
                parts = line.split("|||DELIM|||", 1)
                if len(parts) < 2:
                    continue
                parsed = _parse_message_row(
                    parts[0].strip(),
                    parts[1].strip(),
                    contacts=contacts,
                )
                if parsed:
                    results.append(parsed)
    return results
