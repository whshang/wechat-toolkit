# ops-tui

TUI-first WeChat Ops Copilot built on top of `wechat-toolkit` and `open-agent-sdk`.

## Current status

This is the M1 bootstrap for the local ops client:
- TUI shell with `chat / inbox / monitor / reply-queue`
- first-run setup wizard
- local config saved to `~/.wechat-toolkit/ops-tui/config.json`
- local slash-command fallback for direct CLI access
- agent mode for anthropic-compatible backends

## Install

```bash
cd apps/ops-tui
npm install --ignore-scripts
```

Note:
- The npm registry package for `@shipany/open-agent-sdk` currently has a broken `postinstall` path.
- The package is installed from npm and uses `--ignore-scripts` as a workaround.

## Run

```bash
cd apps/ops-tui
npm run dev
```

## First-run setup

On first launch, the app opens a setup wizard and asks for:
1. Base URL
2. API key
3. Model name

After entering the model name, the app queries `https://models.dev/api.json` and tries to fill model metadata such as context window and output limit.

The config is stored locally at:

```bash
~/.wechat-toolkit/ops-tui/config.json
```

## Modes

### Anthropic-compatible mode

If the saved config is `anthropic-compatible`, the app initializes `open-agent-sdk` and uses natural-language chat.

### Slash-command fallback

If setup is incomplete, or if the backend is not in agent mode, you can still use local slash commands:

```text
/help
/setup
/config
/recent 10
/groups AI
/msg 产品 3 200
/search AI 7 50
/digest 1
/sns 1
/notify
/health
/wechat recent 5
```

These commands call the local `wechat` CLI directly.

## Validation completed

The following are already verified:
- `npm run typecheck`
- TUI launch enters setup mode when no config exists
- config save/load works with a temporary HOME
- local `wechat` CLI bridge works for `recent` and `health`

## Next steps

- monitor runtime and local inbox state
- reply queue data model
- whitelist / cooldown rules
- semi-automatic send flow
- stronger agent orchestration after provider config is stable
