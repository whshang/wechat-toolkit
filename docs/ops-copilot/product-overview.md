# WeChat Ops Copilot Overview

## What This Product Is

WeChat Ops Copilot is a macOS-first local operations tool built on top of `wechat-toolkit`.

Its purpose is not to replace the native WeChat client. Its purpose is to turn local WeChat data into an operational workflow.

Core value:
- query and summarize chats
- monitor group chats, private chats, and moments
- extract leads, risks, and follow-up tasks
- manage semi-automatic reply workflows with strong guardrails

## Operator-Facing Quality Bar

Every operator-facing summary should try to answer:
- what happened
- why it matters
- who matters
- what risk exists
- what lead/opportunity exists
- what the operator should do next

This quality bar applies to:
- natural-language chat summaries
- inbox headlines
- reply queue review context
- future GUI cards and notifications

## Target Users

Primary users:
- community operators managing active groups
- sales / partnership operators handling many WeChat conversations
- founder-operators using WeChat as a CRM-like workflow

Priority order:
1. group chat operations
2. private chat follow-up
3. moments signal extraction

## Product Surfaces

Current surface:
- `apps/ops-tui`

Planned future surfaces:
- daemon mode for continuous monitoring
- native macOS GUI for broader operator adoption
