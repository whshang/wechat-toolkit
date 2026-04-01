# 故障排除指南

## 常见问题

### 1. "微信未运行"
**原因**：scan_keys 需要读取微信进程内存
**解决**：打开微信并登录，等待主界面加载完成后再试

### 2. "task_for_pid 失败" / scan_keys 报错
**原因**：微信更新后签名变化，scan_keys 无法 attach
**解决**：
```bash
killall WeChat; sleep 2
WECHAT_APP=/Applications/WeChat.app; [ -d /Applications/微信.app ] && WECHAT_APP=/Applications/微信.app
codesign --force --deep --sign - "$WECHAT_APP"
open "$WECHAT_APP"
# 等待登录完成后重试
```

### 3. "提取密钥失败"
**可能原因**：
- 微信刚启动还没加载完 → 等 10 秒重试
- DevToolsSecurity 未开启 → `sudo DevToolsSecurity -enable`
- scan_keys 二进制不兼容 → 需要重新编译

### 4. "密钥缓存已失效"
**原因**：微信重启后密钥变化（正常现象）
**处理**：工具会自动重新提取，无需手动操作

### 5. 查询很慢
**可能原因**：
- 首次运行需要配对所有 DB 密钥（优化后约 1-2 分钟）
- 数据库文件被锁定（工具会自动重试 3 次）
**解决**：
- 确保没有其他程序在访问微信 DB
- 等待自动重试完成

### 6. "database is locked"
**原因**：微信正在写入数据库
**处理**：工具会自动重试 3 次（间隔 0.5s/1s/1.5s），通常第 2 次就能成功

### 7. 消息截断提示
**原因**：默认每次查询最多返回 2000 条消息
**解决**：使用 `--limit` 参数调整：
```bash
wechat msg "群名" 30 --limit 5000
```

### 8. 找不到群
**检查**：
1. 群名用模糊匹配，只需输关键词
2. 确认群还存在（退群后无法查到）
3. 试试 `wechat groups` 列出所有群

### 9. wxid 检测错误（多账号场景）
**解决**：手动指定 wxid：
```bash
wechat config set-wxid wxid_xxxxx
wechat config show-wxid  # 确认
```

## 健康检查

一键检查所有依赖：
```bash
bash scripts/health_check.sh
```
