#!/usr/bin/env python3
"""
WeChat DB Tool - 微信数据库查询工具
CLI 入口，自动管理密钥 + 查询消息 + 群摘要导出
"""
import os, sys, json

from wechat_keys import ensure_keys
from wechat_query import (
    find_group, list_groups, get_messages, get_recent_sessions,
    resolve_contacts, search_messages, MSG_DEFAULT_LIMIT, SEARCH_DEFAULT_DAYS,
)
from wechat_config import (
    load_config, save_config, add_important_group, export_digest,
    set_wxid, show_wxid,
)
from wechat_sns import (
    get_sns_timeline, get_user_moments, search_moments,
    get_sns_notifications, get_sns_stats, format_moment,
    format_moment_compact, export_moments_md,
    SNS_DEFAULT_LIMIT,
)


def print_usage():
    print("""WeChat DB Tool - 微信数据库查询工具

用法: wechat <命令> [参数]

命令:
  keys                      提取/刷新密钥
  recent [数量]             最近会话（默认20）
  groups                    列出所有群
  groups search <关键词>    搜索群
  msg <群名> [天数] [--limit N]  查看群消息（默认7天，默认2000条）
  search <关键词> [天数] [--limit N]  搜索消息（默认7天，默认30条）
  digest [天数]             重要群简报
  important list            查看重要群列表
  important add <群名> [优先级] [天数]  添加重要群
  important remove <群名>   移除重要群
  sns [天数] [--limit N|--all] [--compact]  浏览朋友圈动态（默认7天）
  sns user <昵称/备注> [天数]  查看某人的朋友圈
  sns search <关键词>       搜索朋友圈内容
  sns notify                查看点赞/评论通知
  sns stats                 朋友圈统计
  sns [天数] --export <文件路径>  导出朋友圈为 Markdown
  config                    查看配置
  config set-wxid <wxid>    手动设置微信账号 wxid
  config show-wxid          显示当前 wxid 信息""")


def main():
    args = sys.argv[1:]
    if not args:
        print_usage()
        return

    cmd = args[0]

    # config 子命令（部分不需要密钥）
    if cmd == "config":
        if len(args) > 1 and args[1] == "set-wxid":
            if len(args) < 3:
                print("用法: wechat config set-wxid <wxid>")
                return
            set_wxid(args[2])
            print(f"wxid 已设置为: {args[2]}")
            return
        if len(args) > 1 and args[1] == "show-wxid":
            show_wxid()
            return
        config = load_config()
        print(json.dumps(config, indent=2, ensure_ascii=False))
        return

    if cmd == "keys":
        cache = ensure_keys()
        print(f"密钥状态: {len(cache)} 个数据库已匹配")
        return

    cache = ensure_keys()
    if not cache:
        return

    if cmd == "recent":
        limit = int(args[1]) if len(args) > 1 else 20
        contacts = resolve_contacts(cache)
        for s in get_recent_sessions(cache, limit, contacts=contacts):
            tag = {"群聊": "👥", "私聊": "💬", "公众号": "📢",
                   "系统通知": "🔔", "其他": "❓"}.get(s["type"], "❓")
            print(f"{s['time']} {tag}{s['type']} | {s['display']}: {s['summary']}")

    elif cmd == "groups":
        if len(args) > 1 and args[1] == "search":
            pattern = args[2] if len(args) > 2 else ""
            for gid, name in find_group(cache, pattern):
                print(f"{gid} | {name}")
        else:
            for gid, name in list_groups(cache):
                print(f"{gid} | {name}")

    elif cmd == "msg":
        if len(args) < 2:
            print("用法: wechat msg <群名关键词> [天数] [--limit N]")
            return
        days = 7
        limit = MSG_DEFAULT_LIMIT
        # 解析可选参数
        i = 2
        while i < len(args):
            if args[i] == "--limit" and i + 1 < len(args):
                limit = int(args[i + 1])
                i += 2
            else:
                days = int(args[i])
                i += 1

        groups = find_group(cache, args[1])
        if not groups:
            print(f"未找到包含 '{args[1]}' 的群")
            return
        gid, gname = groups[0]
        contacts = resolve_contacts(cache)
        msgs = get_messages(cache, gid, days=days, contacts=contacts, limit=limit)
        print(f"=== {gname}（最近{days}天，{len(msgs)}条消息）===")
        if len(msgs) >= limit:
            print(f"[提示] 消息已截断至 {limit} 条，可用 --limit N 调整")
        for m in msgs:
            sender = f"【{m['sender']}】" if m["sender"] else ""
            print(f"[{m['time']}] {sender}{m['content']}")

    elif cmd == "digest":
        days = int(args[1]) if len(args) > 1 else None
        print(export_digest(cache, days))

    elif cmd == "important":
        if len(args) < 2:
            print("用法: wechat important <list|add|remove> [参数]")
            return
        subcmd = args[1]
        if subcmd == "list":
            config = load_config()
            for g in config.get("important_groups", []):
                print(f"[{g.get('priority','normal')}] {g['name']} "
                      f"({g['chatroom_id']}) - {g.get('summary_days',3)}天")
        elif subcmd == "add":
            if len(args) < 3:
                print("用法: wechat important add <群名关键词> [priority] [days]")
                return
            groups = find_group(cache, args[2])
            if not groups:
                print(f"未找到包含 '{args[2]}' 的群")
                return
            gid, gname = groups[0]
            priority = args[3] if len(args) > 3 else "normal"
            days = int(args[4]) if len(args) > 4 else 3
            add_important_group(gname, gid, priority=priority, days=days)
            print(f"已添加重要群: {gname} (优先级:{priority}, 摘要:{days}天)")
        elif subcmd == "remove":
            config = load_config()
            config["important_groups"] = [
                g for g in config["important_groups"]
                if args[2].lower() not in g["name"].lower()
            ]
            save_config(config)
            print("已移除")

    elif cmd == "search":
        if len(args) < 2:
            print("用法: wechat search <关键词> [天数] [--limit N]")
            return
        keyword = args[1].strip()
        if not keyword:
            print("搜索关键词不能为空")
            return

        days = SEARCH_DEFAULT_DAYS
        limit = 30
        i = 2
        while i < len(args):
            if args[i] == "--limit" and i + 1 < len(args):
                limit = int(args[i + 1])
                i += 2
            else:
                days = int(args[i])
                i += 1

        contacts = resolve_contacts(cache)
        results = search_messages(cache, keyword, days=days, contacts=contacts, limit=limit)
        if not results:
            print(f"最近{days}天未找到包含 '{keyword}' 的消息")
            return

        print(f"=== 消息搜索: '{keyword}'（最近{days}天，{len(results)}条）===")
        for item in results:
            sender = f"【{item['sender']}】" if item["sender"] else ""
            print(f"[{item['time']}] {sender}{item['content']}")

    elif cmd == "sns":
        _handle_sns(args[1:], cache)

    else:
        print_usage()


def _handle_sns(args: list, cache: dict):
    """处理朋友圈子命令"""
    contacts = resolve_contacts(cache)

    if not args:
        _sns_timeline(cache, contacts, days=7)
        return

    subcmd = args[0]

    if subcmd == "user":
        if len(args) < 2:
            print("用法: wechat sns user <昵称/备注> [天数]")
            return
        days = int(args[2]) if len(args) > 2 else 30
        name, moments = get_user_moments(
            cache, args[1], days=days, contacts=contacts
        )
        if not moments:
            print(f"未找到 '{args[1]}' 的朋友圈动态")
            return
        print(f"=== {name} 的朋友圈（最近{days}天，{len(moments)}条）===")
        for m in moments:
            print(format_moment(m, contacts))
            print()

    elif subcmd == "search":
        if len(args) < 2:
            print("用法: wechat sns search <关键词>")
            return
        moments = search_moments(cache, args[1], contacts=contacts)
        if not moments:
            print(f"未找到包含 '{args[1]}' 的朋友圈")
            return
        print(f"=== 朋友圈搜索: '{args[1]}'（{len(moments)}条结果）===")
        for m in moments:
            print(format_moment(m, contacts))
            print()

    elif subcmd == "notify":
        notifications = get_sns_notifications(cache, contacts=contacts)
        if not notifications:
            print("暂无互动通知")
            return
        print(f"=== 朋友圈互动通知（{len(notifications)}条）===")
        for n in notifications:
            content = f": {n['content']}" if n["content"] else ""
            print(f"[{n['time']}] {n['from']} {n['type']}{content}")

    elif subcmd == "stats":
        stats = get_sns_stats(cache, contacts=contacts)
        if not stats:
            print("获取统计失败")
            return
        print(f"=== 朋友圈统计 ===")
        print(f"总动态数: {stats['total']}")
        print(f"\n发布最多的好友:")
        for i, u in enumerate(stats["top_users"], 1):
            print(f"  {i}. {u['name']} — {u['count']}条")

    else:
        # 解析天数 + 可选参数
        days = 7
        limit = SNS_DEFAULT_LIMIT
        compact = False
        export_path = ""
        i = 0
        while i < len(args):
            if args[i] == "--limit" and i + 1 < len(args):
                limit = int(args[i + 1])
                i += 2
            elif args[i] == "--all":
                limit = 0  # 0 = 不限数量
                i += 1
            elif args[i] == "--compact":
                compact = True
                i += 1
            elif args[i] == "--export" and i + 1 < len(args):
                export_path = args[i + 1]
                i += 2
            else:
                try:
                    days = int(args[i])
                except ValueError:
                    print(f"未知子命令: {args[i]}")
                    return
                i += 1
        _sns_timeline(cache, contacts, days=days, limit=limit,
                      compact=compact, export_path=export_path)


def _sns_timeline(cache: dict, contacts: dict, days: int = 7,
                  limit: int = SNS_DEFAULT_LIMIT,
                  compact: bool = False, export_path: str = ""):
    """浏览朋友圈时间线"""
    moments = get_sns_timeline(cache, days=days, limit=limit, contacts=contacts)
    if not moments:
        print(f"最近{days}天没有朋友圈动态")
        return

    # 导出模式
    if export_path:
        md = export_moments_md(moments, contacts, title=f"朋友圈动态（最近{days}天）")
        path = os.path.expanduser(export_path)
        with open(path, "w", encoding="utf-8") as f:
            f.write(md)
        print(f"已导出 {len(moments)} 条动态到: {path}")
        return

    print(f"=== 朋友圈时间线（最近{days}天，{len(moments)}条）===")

    if compact:
        for m in moments:
            print(format_moment_compact(m, contacts))
    else:
        for m in moments:
            print(format_moment(m, contacts))
            print()


if __name__ == "__main__":
    main()
