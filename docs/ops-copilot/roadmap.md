# WeChat Ops Copilot Roadmap

## Stage 4: Product Quality

Goals:
- improve operator-facing usability and output quality

Key tasks:
- centralize summary/output policy in shared core helpers
- make summaries more explicit about risk, lead, and next actions
- keep config and queue status readable for operators

## Stage 5: Shared Core + GUI Evolution

Goals:
- prepare for a native macOS GUI without rewriting business logic

Key tasks:
- extract reusable runtime/core from TUI
- keep runtime independent of terminal rendering
- define daemon contracts and client interfaces
- reuse SQLite/runtime services across TUI, daemon, and GUI
