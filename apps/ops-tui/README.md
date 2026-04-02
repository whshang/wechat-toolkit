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
- reply queue runtime can be exercised end-to-end against the local SQLite runtime layer (draft → approved/rejected/sent/failed, audit log, whitelist/stoplist/cooldown safety gates)

## Actual WeChat message delivery status

Conclusion as of 2026-04-02:

- **Actual outbound WeChat message delivery is NOT currently implemented or verified in this repo.**
- The current `reply queue` / `sendReply()` path only updates local SQLite state and audit records; it does **not** call WeChat, AppleScript, UI automation, accessibility APIs, or any other outbound send bridge.
- Therefore the repo has verified **local reply workflow + SQLite runtime behavior**, but **not** real WeChat message delivery.

Evidence:

- `src/storage/reply-queue.ts` marks a reply as `sent` by updating the `reply_queue` row, writing audit logs, and recording cooldowns.
- No WeChat outbound implementation exists in the codebase (no send bridge via AppleScript / accessibility / UI automation).
- `src/test/reply-audit-live-check.ts` and `scripts/live-safety-storage-check.ts` validate the local runtime behavior only.
- `src/storage/safety-gate.ts` explicitly keeps auto-send runtime disabled until end-to-end safety and outbound delivery are proven.

Current blocker to real-world verification:

- The blocking issue is primarily **technical**, not merely environmental: the repository does not yet contain a real WeChat send mechanism to exercise.
- A live macOS/WeChat environment may be present, but without an outbound bridge there is no safe, supported path in this codebase to prove real message delivery.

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

Additional UX/runtime verification completed for inbox + operator workflow:
- `npm run check:inbox`
  - verifies active inbox uses real alert rows from `alerts` table
  - verifies filtering by urgency (`severity`), `source_type`, `alert_type`, and `status`
  - verifies sorting by urgency/default, source, and rule type
  - verifies bulk ack / bulk dismiss operate only on the visible filtered queue
  - verifies dismissed duplicates do not appear as active inbox items
- `npm run check:operator-workflow`
  - seeds realistic alert rows across group / private / moments sources
  - verifies inbox sorting/filtering, unresolved badge counts, and visible queue changes after operator actions
  - verifies broader operator workflow, not only targeted checks: draft → approved → sent and draft → rejected
  - verifies enriched reply queue context, safety-gate persistence, and reply audit history

Python runtime verification:
- `python3 -m pytest tests/test_alerts_dedupe_runtime.py`
  - verifies repeated events are suppressed while matching alerts are `new` or `acked`
  - verifies dismissed alerts do not block a newly created alert with the same dedupe key

## Next steps

- monitor runtime and local inbox state under larger / noisier datasets
- reply queue data model
- whitelist / cooldown rules
- implement and safety-review a real outbound WeChat send bridge before claiming semi-automatic send flow is validated
- stronger agent orchestration after provider config is stable

## Remaining risks

- Inbox checks currently validate storage/runtime semantics and TUI-facing data ordering, but do not yet perform a fully interactive keystroke-driven Ink snapshot test.
- Dedupe runtime is verified at the Python alert-creation layer and at inbox visibility level, but not yet with a continuously running watcher loop against a long-lived production metadata DB.
- The broader operator workflow is validated through local DB-backed runtime scripts; it still stops short of a real outbound WeChat send integration proof.
- Source/rule sorting is deterministic for current enumerated values; newly introduced source types or rule categories will need explicit ordering rules and regression coverage.
