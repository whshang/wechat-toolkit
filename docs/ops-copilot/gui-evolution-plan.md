# GUI Evolution Plan

## Goal

Evolve from a TUI-first product into a native macOS GUI without rewriting runtime logic.

## Reuse Principle

The GUI should reuse the same:
- WeChat data access layer
- alert/reply/session persistence
- monitor and safety logic
- operator-facing summary policy

The GUI should not reimplement:
- monitor rule evaluation
- reply safety checks
- persistence schema
- summary formatting policy

## Proposed Evolution Path

### Phase 1: Shared Core Inside `apps/ops-tui`

Current step:
- move shared types, policy, and formatting into `src/core/`
- keep storage reusable and UI-agnostic

### Phase 2: Background Daemon

Add daemon mode as the long-running process that:
- polls WeChat data
- evaluates monitor rules
- writes alerts/reply candidates into SQLite
- emits local notifications and client-readable events

Recommended initial interface:
- SQLite as source of truth
- optional local HTTP/JSON or stdout-json stream for clients

### Phase 3: Native macOS GUI

Build a macOS client that:
- reads queue state from the same runtime store
- sends actions through the same runtime services
- renders richer cards for inbox, monitor, and reply review
- uses native notifications and windowing while keeping business logic shared

## Why Native macOS GUI Instead of Rebuilding from Scratch

Because the product problem is not rendering. The product problem is reliable operations state, safety, and summarization quality.

If GUI work starts by rewriting runtime logic, the result will drift from the validated TUI path and duplicate the highest-risk code.

## Boundary Checklist

Before GUI implementation, keep these boundaries true:
- runtime modules do not import Ink
- shared message/session types live outside screens
- summary policy lives outside the agent constructor and outside views
- client-only state stays in screens, not in runtime services
