# WeChat Toolkit - AI Agent Instructions

> 本文件为 AI 编码助手提供微信数据查询工具的使用指引。
> 项目默认面向 Claude Code 的统一 skill：`skills/wechat-toolkit/`。

## 可用工具

本项目提供 `wechat` CLI 命令，可查询 macOS 微信的群消息和朋友圈数据。

### 群消息相关

```bash
wechat recent              # 最近会话列表
wechat groups              # 所有群列表
wechat groups search "关键词" # 搜索群
wechat msg "群名" 7        # 查看群最近7天消息（模糊匹配群名）
wechat msg "群名" 30 --limit 5000  # 大群查询
wechat search "关键词" 7 --limit 50  # 全库消息搜索
wechat digest              # 重要群消息摘要
wechat important list      # 查看重要群列表
wechat important add "群名" high 7  # 添加重要群
```

### 朋友圈相关

```bash
wechat sns                 # 最近7天朋友圈（默认50条）
wechat sns 1 --all         # 今天全部朋友圈（不截断）
wechat sns 3 --all         # 最近3天全部
wechat sns 3 --compact     # 紧凑模式（每条一行）
wechat sns user "昵称"     # 某人最近30天朋友圈
wechat sns user "昵称" 90  # 某人最近90天
wechat sns search "关键词" # 搜索朋友圈文案
wechat sns notify          # 点赞/评论通知
wechat sns stats           # 发布排名统计
wechat sns 7 --all --export ~/Downloads/moments.md  # 导出Markdown
```

### 配置管理

```bash
wechat keys                # 提取/刷新密钥
wechat config              # 查看配置
wechat config set-wxid <wxid>  # 手动设置微信账号
wechat config show-wxid    # 查看当前 wxid
```

## 使用规则

### 数据完整性

- 分析朋友圈时**必须**使用 `--all` 参数获取全部数据
- 默认 limit=50 仅适合快速浏览，正式分析/报告必须 `--all`
- 宁可多拉几天数据，也不要因为 limit 截断导致遗漏

### 广告过滤（仅分析时）

- **过滤**：无文案 + 无互动 + 营销昵称；多人同时段相同文案
- **保留**：有个人观点的营销人员；有互动的内容
- 不确定是否广告时，**保留**

### 群消息总结格式

1. 一句话摘要
2. 关键话题（按重要性排序，不超过5个）
3. 行动项/待办
4. 重要链接/资源
5. 关键人物发言

### HTML 报告

生成 HTML 报告时必须包含：
- 暗色主题（朋友圈报告）或白色主题（群聊报告）
- 下载长图 + 下载 HTML 按钮（底部固定栏）
- html2canvas 截图前注入 `#capture-fix` CSS 覆盖动画

## 故障排除

| 错误 | 解决方案 |
|------|---------|
| `task_for_pid 失败` | `killall WeChat; sleep 2; WECHAT_APP=/Applications/WeChat.app; [ -d /Applications/微信.app ] && WECHAT_APP=/Applications/微信.app; codesign --force --deep --sign - "$WECHAT_APP"; open "$WECHAT_APP"` |
| `密钥提取失败` | 确保微信已登录 + 打开聊天窗口 + `sudo DevToolsSecurity -enable` |
| `database is locked` | 自动重试3次，通常无需干预 |
| 密钥缓存失效 | `wechat keys` 重新提取 |

## 详细文档

更多细节参见统一技能文档：
- `skills/wechat-toolkit/SKILL.md` — 群消息、朋友圈、HTML 报告、排障统一指南
