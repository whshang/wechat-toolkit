#!/bin/bash
# ═══════════════════════════════════════════════════════════════
# WeChat Toolkit 一键安装脚本
# 支持 macOS (Apple Silicon / Intel)
# ═══════════════════════════════════════════════════════════════
set -e

# 颜色定义
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color
BOLD='\033[1m'

# 项目目录（脚本所在目录）
TOOLKIT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_DIR="$TOOLKIT_DIR/src"

echo ""
echo -e "${CYAN}${BOLD}═══════════════════════════════════════${NC}"
echo -e "${CYAN}${BOLD}   WeChat Toolkit 安装程序${NC}"
echo -e "${CYAN}${BOLD}═══════════════════════════════════════${NC}"
echo ""

# ── 1. 检查 macOS ──
echo -e "${BLUE}[1/8]${NC} 检查系统环境..."
if [[ "$(uname)" != "Darwin" ]]; then
    echo -e "${RED}[!] 仅支持 macOS${NC}"
    exit 1
fi

ARCH=$(uname -m)
echo -e "  ${GREEN}✓${NC} macOS $(sw_vers -productVersion) ($ARCH)"

# ── 2. 检查/安装 Homebrew ──
echo -e "${BLUE}[2/8]${NC} 检查 Homebrew..."
if ! command -v brew &> /dev/null; then
    echo -e "  ${YELLOW}⚠${NC} Homebrew 未安装"
    echo -e "  正在安装 Homebrew（需要管理员密码）..."
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
fi
echo -e "  ${GREEN}✓${NC} Homebrew 已就绪"

# ── 3. 安装 sqlcipher ──
echo -e "${BLUE}[3/8]${NC} 检查 sqlcipher..."
SQLCIPHER=""
if [[ -x "/opt/homebrew/opt/sqlcipher/bin/sqlcipher" ]]; then
    SQLCIPHER="/opt/homebrew/opt/sqlcipher/bin/sqlcipher"
elif [[ -x "/usr/local/opt/sqlcipher/bin/sqlcipher" ]]; then
    SQLCIPHER="/usr/local/opt/sqlcipher/bin/sqlcipher"
fi

if [[ -z "$SQLCIPHER" ]]; then
    echo -e "  正在安装 sqlcipher..."
    brew install sqlcipher
    if [[ -x "/opt/homebrew/opt/sqlcipher/bin/sqlcipher" ]]; then
        SQLCIPHER="/opt/homebrew/opt/sqlcipher/bin/sqlcipher"
    else
        SQLCIPHER="/usr/local/opt/sqlcipher/bin/sqlcipher"
    fi
fi
echo -e "  ${GREEN}✓${NC} sqlcipher: $SQLCIPHER"

# ── 4. 编译 scan_keys ──
echo -e "${BLUE}[4/8]${NC} 编译 scan_keys..."
cd "$SRC_DIR"

if [[ -f scan_keys ]]; then
    echo -e "  ${YELLOW}→${NC} 已存在，重新编译..."
fi

cc -O2 -o scan_keys scan_keys.c 2>/dev/null
if [[ $? -ne 0 ]]; then
    echo -e "  ${RED}[!] 编译失败，请确保已安装 Xcode Command Line Tools:${NC}"
    echo -e "      xcode-select --install"
    exit 1
fi

# 签名（赋予进程调试权限）
codesign -s - --entitlements entitlements.plist -f scan_keys 2>/dev/null
echo -e "  ${GREEN}✓${NC} scan_keys 编译 + 签名完成"

# ── 5. 创建全局命令 ──
echo -e "${BLUE}[5/8]${NC} 创建全局命令..."
mkdir -p ~/bin

cat > ~/bin/wechat << SCRIPT
#!/bin/bash
exec python3 "$SRC_DIR/wechat_tool.py" "\$@"
SCRIPT
chmod +x ~/bin/wechat

# 检查 PATH
if [[ ":$PATH:" != *":$HOME/bin:"* ]]; then
    echo -e "  ${YELLOW}⚠${NC} ~/bin 不在 PATH 中，正在添加..."
    SHELL_RC=""
    if [[ -f ~/.zshrc ]]; then
        SHELL_RC=~/.zshrc
    elif [[ -f ~/.bash_profile ]]; then
        SHELL_RC=~/.bash_profile
    elif [[ -f ~/.bashrc ]]; then
        SHELL_RC=~/.bashrc
    fi
    if [[ -n "$SHELL_RC" ]]; then
        echo '' >> "$SHELL_RC"
        echo '# WeChat Toolkit' >> "$SHELL_RC"
        echo 'export PATH="$HOME/bin:$PATH"' >> "$SHELL_RC"
        echo -e "  ${GREEN}✓${NC} 已添加到 $SHELL_RC（重启终端或 source $SHELL_RC 生效）"
    fi
fi
echo -e "  ${GREEN}✓${NC} 全局命令: ~/bin/wechat"

# ── 6. 安装 Claude Code Skill ──
echo -e "${BLUE}[6/8]${NC} 安装 Claude Code Skill..."

CLAUDE_SKILLS_DIR="$HOME/.claude/skills"
CLAUDE_DEST="$CLAUDE_SKILLS_DIR/wechat-toolkit"
TIMESTAMP="$(date +%Y%m%d%H%M%S)"

mkdir -p "$CLAUDE_SKILLS_DIR"

echo -e "  ${CYAN}[Claude Code]${NC}"

for legacy in wechat-db wechat-sns wechat-report; do
    LEGACY_DEST="$CLAUDE_SKILLS_DIR/$legacy"
    if [[ -d "$LEGACY_DEST" ]]; then
        echo -e "    ${YELLOW}→${NC} 发现旧版 $legacy，备份为 ${legacy}.bak.$TIMESTAMP"
        mv "$LEGACY_DEST" "${LEGACY_DEST}.bak.$TIMESTAMP"
    fi
done

if [[ -d "$CLAUDE_DEST" ]]; then
    echo -e "    ${YELLOW}→${NC} 已存在 wechat-toolkit，备份并更新..."
    mv "$CLAUDE_DEST" "${CLAUDE_DEST}.bak.$TIMESTAMP"
fi

cp -R "$TOOLKIT_DIR/skills/wechat-toolkit" "$CLAUDE_DEST"
echo -e "    ${GREEN}✓${NC} wechat-toolkit 已安装到 ~/.claude/skills/"
echo -e "    ${GREEN}✓${NC} 默认使用统一 Skill：群消息 + 朋友圈 + 报告 + 排障"

# ── 7. 生成 AGENTS.md（Codex/OpenClaw 通用指令）──
echo -e "${BLUE}[7/8]${NC} 生成 AGENTS.md..."
if [[ ! -f "$TOOLKIT_DIR/AGENTS.md" ]]; then
    echo -e "  ${YELLOW}→${NC} AGENTS.md 将在后续步骤创建"
fi
echo -e "  ${GREEN}✓${NC} AGENTS.md 就绪"

# ── 8. 启用 DevToolsSecurity ──
echo -e "${BLUE}[8/8]${NC} 检查 DevToolsSecurity..."
if DevToolsSecurity 2>/dev/null | grep -q "enabled"; then
    echo -e "  ${GREEN}✓${NC} DevToolsSecurity 已启用"
else
    echo -e "  ${YELLOW}⚠${NC} DevToolsSecurity 未启用（密钥提取需要此权限）"
    echo -e "  运行以下命令启用（需要管理员密码）:"
    echo -e "  ${BOLD}sudo DevToolsSecurity -enable${NC}"
fi

# ── 8. 微信签名提醒 ──
echo ""
echo -e "${CYAN}${BOLD}═══════════════════════════════════════${NC}"
echo -e "${GREEN}${BOLD}   安装完成！${NC}"
echo -e "${CYAN}${BOLD}═══════════════════════════════════════${NC}"
echo ""
echo -e "  ${BOLD}首次使用前，请确保：${NC}"
echo ""
echo -e "  1. 微信已登录运行中"
echo ""
echo -e "  2. 对微信 App 重新签名（每次微信更新后需要做一次）："
echo -e "     ${BOLD}killall WeChat; sleep 2${NC}"
echo -e "     ${BOLD}WECHAT_APP=/Applications/WeChat.app; [ -d /Applications/微信.app ] && WECHAT_APP=/Applications/微信.app${NC}"
echo -e "     ${BOLD}codesign --force --deep --sign - \"\$WECHAT_APP\"${NC}"
echo -e "     ${BOLD}open \"\$WECHAT_APP\"${NC}"
echo ""
echo -e "  3. 启用 DevToolsSecurity："
echo -e "     ${BOLD}sudo DevToolsSecurity -enable${NC}"
echo ""
echo -e "  ${BOLD}然后运行：${NC}"
echo -e "     ${GREEN}wechat keys${NC}    — 首次提取密钥（约1-2分钟）"
echo -e "     ${GREEN}wechat recent${NC}  — 查看最近会话"
echo -e "     ${GREEN}wechat sns 1${NC}   — 查看今天朋友圈"
echo ""
echo -e "  Claude Code 默认会从 ${GREEN}~/.claude/skills/wechat-toolkit${NC} 加载统一 Skill"
echo -e "  更多命令请运行 ${GREEN}wechat${NC} 查看帮助"
echo ""
