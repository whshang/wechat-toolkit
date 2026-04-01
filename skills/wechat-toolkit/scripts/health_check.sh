#!/bin/bash
# WeChat Toolkit health check

TOOLKIT_DIR="$(cd "$(dirname "$0")/../../../src" 2>/dev/null && pwd)"
if [ -z "$TOOLKIT_DIR" ] || [ ! -d "$TOOLKIT_DIR" ]; then
    WECHAT_CMD="$(command -v wechat 2>/dev/null || echo "$HOME/bin/wechat")"
    if [ -f "$WECHAT_CMD" ]; then
        TOOLKIT_DIR="$(sed -n 's|^exec python3 "\(.*\)/wechat_tool.py".*|\1|p' "$WECHAT_CMD" | head -1)"
    fi
    if [ -z "$TOOLKIT_DIR" ] && [ -L "$WECHAT_CMD" ]; then
        TOOLKIT_DIR="$(dirname "$(readlink "$WECHAT_CMD")")"
    fi
fi

if [ -d "$HOME/.claude/skill-data/wechat-toolkit" ]; then
    DATA_DIR="$HOME/.claude/skill-data/wechat-toolkit"
elif [ -d "$HOME/.claude/skill-data/wechat-db" ]; then
    DATA_DIR="$HOME/.claude/skill-data/wechat-db"
else
    DATA_DIR="${WECHAT_TOOLKIT_DATA:-$HOME/.wechat-toolkit}"
fi

echo "=== WeChat Toolkit Health Check ==="
echo ""

echo -n "wechat process: "
if pgrep -x WeChat > /dev/null 2>&1; then
    echo "OK - running (PID: $(pgrep -x WeChat | head -1))"
else
    echo "FAIL - not running"
fi

echo -n "scan_keys:      "
if [ -n "$TOOLKIT_DIR" ] && [ -x "$TOOLKIT_DIR/scan_keys" ]; then
    echo "OK - $TOOLKIT_DIR/scan_keys"
else
    echo "FAIL - missing or not executable"
fi

echo -n "sqlcipher:      "
if [ -x /opt/homebrew/opt/sqlcipher/bin/sqlcipher ] || [ -x /usr/local/opt/sqlcipher/bin/sqlcipher ]; then
    echo "OK - installed"
else
    echo "FAIL - missing (brew install sqlcipher)"
fi

echo -n "wechat command: "
if [ -x "$HOME/bin/wechat" ]; then
    echo "OK - ~/bin/wechat"
elif command -v wechat > /dev/null 2>&1; then
    echo "OK - $(command -v wechat)"
else
    echo "WARN - not found in PATH"
fi

echo -n "keys cache:     "
CACHE="$DATA_DIR/keys_cache.json"
if [ -f "$CACHE" ]; then
    COUNT=$(python3 -c 'import json, sys; print(len(json.load(open(sys.argv[1]))))' "$CACHE" 2>/dev/null)
    echo "OK - ${COUNT:-0} keys"
else
    echo "WARN - missing (created on first run)"
fi

echo -n "config:         "
CONFIG="$DATA_DIR/config.json"
if [ -f "$CONFIG" ]; then
    CONFIG_LINE=$(python3 - "$CONFIG" 2>/dev/null <<'PY'
import json, sys
cfg = json.load(open(sys.argv[1]))
groups = len(cfg.get('important_groups', []))
wxid = cfg.get('wxid', '') or '(auto)'
print(f"OK - {groups} groups, wxid={wxid}")
PY
)
    echo "${CONFIG_LINE:-WARN - missing (created on first run)}"
else
    echo "WARN - missing (created on first run)"
fi

echo -n "db accounts:    "
DB_BASE="$HOME/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files"
if [ -d "$DB_BASE" ]; then
    ACCOUNT_COUNT=$(find "$DB_BASE" -mindepth 2 -maxdepth 2 -type d -name db_storage 2>/dev/null | wc -l | tr -d ' ')
    echo "OK - found $ACCOUNT_COUNT account directories"
else
    echo "FAIL - xwechat_files directory missing"
fi

echo -n "DevToolsSecurity: "
if DevToolsSecurity 2>/dev/null | grep -q "enabled"; then
    echo "OK - enabled"
else
    echo "WARN - disabled (run: sudo DevToolsSecurity -enable)"
fi

echo -n "table cache:    "
TABLE_CACHE="$DATA_DIR/table_map_cache.json"
if [ -f "$TABLE_CACHE" ]; then
    T_COUNT=$(python3 -c 'import json, sys; print(len(json.load(open(sys.argv[1]))))' "$TABLE_CACHE" 2>/dev/null)
    echo "OK - ${T_COUNT:-0} table mappings"
else
    echo "INFO - missing (created on demand)"
fi

echo ""
echo "=== Check Complete ==="
