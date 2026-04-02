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

On first launch, the app opens a setup wizard and guides you through:
1. **Base URL** — e.g. `https://api.anthropic.com` or any Anthropic-compatible proxy
2. **API key** — stored locally only
3. **Model name** — auto-enriched with metadata from `models.dev`
4. **Confirm & test** — an action menu at the final step:
   - 🔍 **Test Connection** — sends a minimal request to verify the API key works before saving. Reports detailed diagnostics (timeout, 401/403/404, rate limits). Tries both Anthropic `/v1/messages` and OpenAI-compatible `/v1/chat/completions` endpoints.
   - 💾 **Save & Continue** — automatically runs the connection test first if the current values have not already passed, then persists config and enters agent mode
   - ← **Back** — return to edit the model name

After setup completes, the app posts a saved config summary into the chat view showing the masked key, selected model, metadata, config path, and last update time.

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

## Branch green discipline

Keep `apps/ops-tui` typecheck green throughout feature development.

Required verification rhythm:

1. **Before starting any new feature work**
   ```bash
   cd apps/ops-tui
   npm run typecheck
   ```
   If this is not green, stop feature work and restore the static baseline first.

2. **After edits that touch shared types or monitor flows**
   Run `npm run typecheck` again, especially after changes under:
   - `src/storage/**`
   - `src/screens/**`
   - any rule/config/type definitions used by monitor or inbox views

3. **Before handoff or commit**
   Re-run:
   ```bash
   cd apps/ops-tui
   npm run typecheck
   ```

4. **If a regression appears**
   Treat restoring typecheck as P0. Fix the static baseline before continuing feature work.

Current branch checkpoint: `apps/ops-tui` typecheck has been re-confirmed green in the current phase.

## Next steps

- monitor runtime and local inbox state
- reply queue data model
- whitelist / cooldown rules
- semi-automatic send flow
- stronger agent orchestration after provider config is stable
