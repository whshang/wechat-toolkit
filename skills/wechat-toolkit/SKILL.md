---
name: wechat-toolkit
description: |
  微信数据查询、群消息总结、朋友圈分析与 HTML 报告生成。只要用户提到微信群消息、群聊总结、微信摘要、重要群、朋友圈、moments、sns、点赞评论通知、导出朋友圈、微信报告、HTML 报告、wechat keys/config/digest/search，或任何与 macOS 微信本地数据库和 `wechat` CLI 相关的任务，都应使用本 skill。即使用户只说“帮我看微信里最近聊了什么”“看看朋友圈”“做成报告”，也优先用本 skill。
user-invocable: true
---

# WeChat Toolkit

统一处理 4 类任务：

1. 群消息查询与总结
2. 朋友圈查询与分析
3. HTML 报告生成
4. 密钥、配置、健康检查与排障

## 使用前提

- 优先使用全局命令 `wechat`
- 如果全局命令不可用，再回退到项目内 `src/wechat_tool.py`
- 本 skill 自带参考资料、模板和健康检查脚本，不依赖仓库内 `skills/` 目录

## 内置资源

- `references/db-schema.md`：群消息数据库结构
- `references/sns-schema.md`：朋友圈数据库结构
- `references/troubleshooting.md`：排障扩展说明
- `references/html-report-guide.md`：HTML 报告规范
- `examples/daily-digest.md`：群消息摘要示例
- `examples/timeline-output.md`：朋友圈输出示例
- `examples/report-sample-data.json`：报告数据结构示例
- `templates/group-summary.html`：群聊 HTML 报告模板
- `scripts/health_check.sh`：健康检查脚本

## 命令速查

```bash
# Keys / config / health
wechat keys
wechat config
wechat config set-wxid <wxid>
wechat config show-wxid
bash scripts/health_check.sh

# Group messages
wechat recent
wechat groups
wechat groups search "关键词"
wechat msg "群名关键词" 7
wechat msg "群名关键词" 30 --limit 5000
wechat search "关键词"
wechat important list
wechat important add "群名关键词" high 7
wechat digest

# Moments
wechat sns 1 --all
wechat sns 3 --all
wechat sns 3 --compact
wechat sns user "昵称" 30
wechat sns search "关键词"
wechat sns notify
wechat sns stats
wechat sns 7 --all --export ~/Downloads/moments.md
```

## 工作流选择

### 1. 群消息 / 群总结

适用表达：
- “查微信群”
- “总结群聊”
- “帮我看 XX 群最近几天聊了啥”
- “微信摘要”
- “重要群简报”

执行步骤：

1. 先用 `wechat groups search "关键词"` 或 `wechat groups` 确认群
2. 用 `wechat msg "群名关键词" 天数 [--limit N]` 拉取原始消息
3. 如需全局搜索，用 `wechat search "关键词"`
4. 如需每日简报，用 `wechat digest`

群消息总结格式固定为：

1. 一句话摘要
2. 关键话题（按重要性排序，不超过 5 个）
3. 行动项 / 待办
4. 重要链接 / 资源
5. 关键人物发言

注意：

- 大群默认 2000 条可能截断，必要时用 `--limit`
- 群名是模糊匹配，不必输入全名
- 输出总结时按主题组织，不要写成流水账

### 2. 朋友圈 / Moments

适用表达：
- “看看朋友圈”
- “今天朋友圈有什么值得关注的”
- “谁发了朋友圈”
- “搜朋友圈”
- “谁给我点赞了”
- “朋友圈报告”

执行步骤：

1. 先拉原始数据，再做分析
2. 正式分析、导出、报告时必须使用 `--all`
3. 如需互动信息，再补 `wechat sns notify`

关键规则：

- 用户要看朋友圈分析 / 报告：必须 `wechat sns N --all`
- 默认 limit=50 只适合快速浏览，不适合正式分析
- 宁可多拉几天，也不要因为截断漏数据

推荐命令：

```bash
wechat sns 1 --all
wechat sns 3 --all
wechat sns user "昵称" 30
wechat sns search "关键词"
wechat sns notify
wechat sns stats
```

广告过滤只在分析阶段做，原始数据不删除：

- 过滤：无文案 + 无互动 + 明显营销昵称；多人同时间段完全相同文案
- 保留：有个人观点的营销人员；有互动内容
- 不确定时保留

### 3. HTML 报告

适用表达：
- “生成报告”
- “做成 HTML”
- “做个网页版”
- “发给老板看”
- “导出报告”

分两类：

1. 群聊报告：白色主题，优先复用 `templates/group-summary.html`
2. 朋友圈报告：暗色主题，按 `references/html-report-guide.md` 规范生成

强制要求：

- 页面底部必须有固定下载栏
- 必须同时提供“下载长图”和“下载 HTML”按钮
- html2canvas 截图前必须注入 `#capture-fix`，覆盖动画和透明状态

群聊报告流程：

1. 先用群消息工作流拉数据并完成总结
2. 参考 `examples/report-sample-data.json` 组织结构化数据
3. 填充 `templates/group-summary.html` 占位符
4. 输出到 `~/Downloads/{群名}-{天数}天总结.html`

朋友圈报告流程：

1. 必须先 `wechat sns N --all`
2. 结合 `wechat sns notify`
3. 按主题分组、保留完整文案与互动信息
4. 使用暗色主题生成 HTML，并遵循 `references/html-report-guide.md`

### 4. Keys / 配置 / 排障

适用表达：
- “wechat keys 失败”
- “密钥提取失败”
- “wxid 不对”
- “数据库锁了”
- “帮我检查环境”

优先顺序：

1. `bash scripts/health_check.sh`
2. `wechat config show-wxid`
3. `wechat keys`
4. 需要时再按 `references/troubleshooting.md` 深入排障

常见处理：

```bash
killall WeChat; sleep 2
WECHAT_APP=/Applications/WeChat.app; [ -d /Applications/微信.app ] && WECHAT_APP=/Applications/微信.app
codesign --force --deep --sign - "$WECHAT_APP"
open "$WECHAT_APP"
sudo DevToolsSecurity -enable
wechat keys
```

## 关键注意事项

1. `wechat keys` 现在依赖 salt-aware 扫描，失败时优先看 `~/.wechat-toolkit/scan_keys.log`
2. 微信更新后如果 attach 失败，先重签名再提 key
3. 多账号场景优先检查 `wechat config show-wxid`
4. `database is locked` 通常会自动重试，无需立即判断为失败
5. 查询朋友圈正式分析时，绝对不要忘记 `--all`
6. 做报告时，群聊走白色主题，朋友圈走暗色主题

## 何时读参考文件

- 需要查表结构时：读 `references/db-schema.md` 或 `references/sns-schema.md`
- 需要处理 HTML 报告细节时：读 `references/html-report-guide.md`
- 需要更详细故障排除时：读 `references/troubleshooting.md`
- 需要确认输出风格时：读 `examples/daily-digest.md` 或 `examples/timeline-output.md`
