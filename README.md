# WeChat Toolkit

macOS 微信数据查询工具包，提供：
- 群消息查询与总结
- 朋友圈浏览、分析与导出
- HTML 报告生成
- keys / config / health check / 排障

项目当前默认面向 Claude Code 发布和安装，统一使用单一 skill：`wechat-toolkit`。

## 功能一览

| 功能 | 命令 | 说明 |
|------|------|------|
| 查看最近会话 | `wechat recent` | 最近 20 个会话 |
| 群消息查询 | `wechat msg "群名" 7` | 查看群最近 7 天消息 |
| 消息搜索 | `wechat search "关键词" 7 --limit 50` | 全库关键词搜索 |
| 重要群简报 | `wechat digest` | 所有重要群消息摘要 |
| 朋友圈浏览 | `wechat sns 1 --all` | 今天全部朋友圈动态 |
| 朋友圈搜索 | `wechat sns search "AI"` | 搜索朋友圈文案 |
| 查看某人动态 | `wechat sns user "昵称"` | 某人最近 30 天朋友圈 |
| 互动通知 | `wechat sns notify` | 点赞/评论通知 |
| 统计信息 | `wechat sns stats` | 发布排名 |
| 导出 Markdown | `wechat sns 7 --all --export ~/Downloads/moments.md` | 全量导出 |

## 系统要求

- **macOS** 12.0+（Monterey 及以上）
- **微信 for Mac** 已安装并登录
- **Homebrew**（安装脚本会自动安装 sqlcipher）
- **Xcode Command Line Tools**（`xcode-select --install`）

## 快速安装

```bash
# 1. 克隆项目
git clone https://github.com/whshang/wechat-toolkit.git
cd wechat-toolkit

# 2. 一键安装
./install.sh
```

安装脚本会自动完成：
- 安装 sqlcipher（通过 Homebrew）
- 编译内存扫描工具 scan_keys
- 创建全局命令 `~/bin/wechat`
- 默认安装统一版 Claude Code Skill 到 `~/.claude/skills/wechat-toolkit/`

## 首次使用

```bash
# 1. 对微信重签名（每次微信更新后需要做一次）
killall WeChat; sleep 2
WECHAT_APP=/Applications/WeChat.app; [ -d /Applications/微信.app ] && WECHAT_APP=/Applications/微信.app
codesign --force --deep --sign - "$WECHAT_APP"
open "$WECHAT_APP"

# 2. 启用 DevToolsSecurity（只需一次）
sudo DevToolsSecurity -enable

# 3. 等微信登录完成后，提取密钥
wechat keys

# 4. 开始使用
wechat recent           # 最近会话
wechat msg "群名" 7     # 群消息
wechat sns 1 --all      # 今天朋友圈
```

## 工作原理

```
┌─────────────────────────────────────────┐
│  scan_keys (C/Mach API)                 │
│  从微信进程内存中提取 SQLCipher 密钥     │
└─────────────────┬───────────────────────┘
                  ↓
┌─────────────────────────────────────────┐
│  wechat_keys.py (密钥管理)              │
│  密钥匹配 → 缓存 → sqlcipher 查询引擎   │
└─────────────────┬───────────────────────┘
                  ↓
┌──────────────────┬──────────────────────┐
│  wechat_query.py │  wechat_sns.py       │
│  群消息/联系人    │  朋友圈/XML解析      │
└──────────────────┴──────────────────────┘
                  ↓
┌─────────────────────────────────────────┐
│  wechat_tool.py (CLI)                   │
│  命令行入口 → 格式化输出                 │
└─────────────────────────────────────────┘
```

**核心原理**：微信 for Mac 使用 SQLCipher 加密数据库。本工具通过 Mach API 从微信进程内存中提取加密密钥，然后用 sqlcipher 命令行工具查询数据库。

**安全说明**：
- 所有数据查询在本地完成，不上传任何数据
- 密钥仅缓存在本机（`~/.wechat-toolkit/keys_cache.json`）
- 用户输入已做 SQL 注入防护

## Claude Code Skill

项目现在维护单一统一 Skill：`wechat-toolkit`。

它覆盖：
- 群消息查询与总结
- 朋友圈浏览、分析与导出
- HTML 报告生成
- keys / config / health check / 排障

### 默认安装位置

安装脚本默认将统一 Skill 安装到，并自动备份旧版 `wechat-db / wechat-sns / wechat-report`：

```bash
~/.claude/skills/wechat-toolkit/
```

### Claude Code 手动安装

```bash
mkdir -p ~/.claude/skills
cp -R skills/wechat-toolkit ~/.claude/skills/
```

### 其他平台

如果需要接入其他 AI 平台，可手动复制统一 Skill 目录：

```bash
cp -R skills/wechat-toolkit <你的技能目录>/
```

项目根目录的 `AGENTS.md` 也提供了通用使用规则。

## Skill 目录结构

统一 Skill 目录如下：

```text
skills/wechat-toolkit/
├── SKILL.md
├── references/
├── examples/
├── scripts/
└── templates/
```

其中：
- `references/` 保存 schema、报告规范和故障排除说明
- `examples/` 保存摘要、时间线和报告样例
- `scripts/health_check.sh` 用于健康检查
- `templates/group-summary.html` 用于群聊 HTML 报告

## 常见问题

### Q: `task_for_pid 失败`
微信更新后签名变化，需要重签名：
```bash
killall WeChat; sleep 2
WECHAT_APP=/Applications/WeChat.app; [ -d /Applications/微信.app ] && WECHAT_APP=/Applications/微信.app
codesign --force --deep --sign - "$WECHAT_APP"
open "$WECHAT_APP"
```

### Q: `密钥提取失败`
- 确保微信已登录并打开了一个聊天窗口
- 运行 `sudo DevToolsSecurity -enable`
- 等微信加载完成（10-15 秒）再试

### Q: `database is locked`
微信正在写入数据库，工具会自动重试 3 次。通常第 2 次就能成功。

### Q: 多微信账号怎么切换？
```bash
wechat config set-wxid wxid_你的wxid
wechat config show-wxid  # 确认
```
工具默认使用最近活跃的账号。

### Q: 查询很慢
首次使用需要配对所有数据库密钥（约 1-2 分钟），后续查询会使用缓存。

## 项目结构

```
wechat-toolkit/
├── install.sh              # 一键安装脚本
├── AGENTS.md               # AI 通用指令（Codex/OpenClaw 等平台读取）
├── src/
│   ├── wechat_tool.py      # CLI 入口
│   ├── wechat_keys.py      # 密钥管理 + SQLCipher 查询
│   ├── wechat_query.py     # 群消息查询
│   ├── wechat_config.py    # 配置管理
│   ├── wechat_sns.py       # 朋友圈查询
│   ├── scan_keys.c         # 内存密钥扫描（C/Mach API）
│   └── entitlements.plist  # 代码签名权限
└── skills/                 # Claude Code Skills
    └── wechat-toolkit/     # 统一 Skill（群消息 / 朋友圈 / 报告 / 排障）
```

## 致谢

- [SQLCipher](https://github.com/nicehash/SQLCipher) — 加密数据库查询引擎
- [html2canvas](https://html2canvas.hertzen.com/) — HTML 转长图
- [Claude Code](https://claude.com/claude-code) — AI 编程助手

## License

MIT
