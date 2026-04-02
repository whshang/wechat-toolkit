# WeChat Ops Copilot Architecture

## High-Level Layers

The product should be understood as four layers:

1. WeChat data access layer
2. agent/orchestration layer
3. runtime/state layer
4. client surface layer

## 1. WeChat Data Access Layer

This layer is the existing toolkit core:
- `src/wechat_keys.py`
- `src/wechat_query.py`
- `src/wechat_sns.py`
- `src/wechat_tool.py`
- `src/scan_keys.c`

Responsibilities:
- key extraction
- local SQLCipher DB access
- group message retrieval
- moments parsing
- CLI access via `wechat`

## 2. Agent / Orchestration Layer

Current implementation uses:
- `open-agent-sdk`

Current files:
- `apps/ops-tui/src/agent/create-agent.ts`
- `apps/ops-tui/src/core/agent-policy.ts`

Responsibilities:
- natural-language interaction
- orchestration of `wechat` CLI queries
- operator-facing summary policy

## 3. Runtime / State Layer

Runtime state must remain reusable across TUI, daemon, and future GUI.

Current files:
- `apps/ops-tui/src/storage/`
- `apps/ops-tui/src/core/chat-types.ts`
- `apps/ops-tui/src/core/runtime-contracts.ts`

Responsibilities:
- SQLite schema + migrations
- monitor rules
- alerts/inbox persistence
- reply queue and audit log persistence
- reply safety policy
- session persistence
- daemon/client integration contracts

Guiding rule:
- runtime/state must not depend on Ink screen components
- UI surfaces may depend on runtime, but runtime may not depend on UI

## 4. Client Surface Layer

Current client:
- TUI (`apps/ops-tui`)

Planned clients:
- daemon mode
- native macOS GUI

### Shared Core Boundary

The new `apps/ops-tui/src/core/` folder is the seed of a future shared core.

It currently contains:
- shared chat message types
- operator-facing formatting helpers
- agent output policy
- runtime/daemon contracts

That means future extraction can move `core/` + `storage/` into a package without rewriting screen logic.

## Desired Evolution

Short term:
- keep `ops-tui` as the proving ground
- centralize operator-facing output rules
- finish runtime verification

Medium term:
- extract `ops-core` package from `core/` + reusable `storage/` services
- expose typed read/write services to TUI and daemon

Long term:
- add a native macOS GUI that reuses the same runtime and persistence layer
