# WeChat Ops Copilot Design

Date: 2026-04-01
Status: Draft
Branch: `feat/ops-tui-open-agent`

## Summary

Build a macOS-first local operations copilot on top of `wechat-toolkit` and `open-agent-sdk`.

The product starts as a TUI application and later evolves into a full Desktop App. Its core value is turning local WeChat data into an operations workflow:

- query and summarize chats
- monitor group chats, private chats, and moments
- extract leads, risks, and follow-up tasks
- generate and send semi-automatic replies for approved scenarios

The primary v1 focus is group chat operations, while still supporting private chat and moments.

## Product Goals

### Primary goals

1. Let operators ask natural-language questions about local WeChat history and get structured answers.
2. Turn passive chat logs into active operational signals: alerts, summaries, tasks, and candidate replies.
3. Support semi-automatic replies for whitelisted contacts and groups with clear guardrails.
4. Reuse the existing `wechat-toolkit` data-access layer instead of rebuilding the WeChat extraction stack.
5. Establish a TUI-first architecture that can later power a full Desktop App.

### Non-goals for v1

1. Full automatic reply across all chats.
2. A polished GUI Desktop App.
3. Multi-device sync or cloud-hosted deployment.
4. Replacing the native WeChat client.
5. A generalized consumer chatbot product.

## Why This Product

`wechat-toolkit` already solves the hardest local-data problem:

- key extraction
- local SQLCipher database access
- group chat query
- moments parsing
- CLI access

What it does not solve yet is the product workflow:

- continuous monitoring
- operational triage
- rule-driven alerts
- reply queues
- agentic conversation over the local data

`open-agent-sdk` is a good orchestration layer because it runs the agent loop in-process, supports custom tools, sessions, permissions, and subagents, and fits a local TUI workflow much better than a web-first chatbot template.

## Target Users

### Primary users

1. Community operators managing active groups.
2. Sales or partnership operators handling many WeChat conversations.
3. Founder-operators using WeChat as a CRM-like workflow.

### Usage priorities

1. Group chat operations
2. Private chat follow-up
3. Moments signal extraction

## Core User Scenarios

### Group operations

- "Summarize what happened in the AI group today."
- "Tell me which conversations need follow-up."
- "Alert me when someone asks about pricing, deadlines, or partnerships."
- "Draft a reply for repeated FAQ questions and send it in a whitelisted group."

### Private chat operations

- "Show me all chats from the last 3 days mentioning hiring or budgets."
- "Extract high-intent leads and propose next actions."
- "Generate a follow-up reply for a lead if no response arrived within 24 hours."

### Moments operations

- "What moments today are relevant to AI, recruiting, or business opportunities?"
- "Which people should I interact with today?"
- "Suggest comments or private-message follow-ups for selected moments."

## Product Shape

The product will be a local macOS operations assistant with four layers:

1. `wechat-toolkit` data layer
2. `open-agent-sdk` orchestration layer
3. local runtime for monitoring and task execution
4. TUI application as the first product surface

The Desktop App phase should reuse the same underlying services and data model instead of replacing them.

## v1 Product Scope

### Included

1. TUI chat interface for natural-language querying.
2. Group/private chat/moments summaries.
3. Monitoring rules for keywords, contacts, groups, and moments themes.
4. Alert inbox for actionable items.
5. Semi-automatic reply queue with whitelist enforcement.
6. Local audit log for all generated and sent replies.

### Excluded

1. Desktop App windowed UI.
2. Cross-device sync.
3. Background cloud services.
4. Fully autonomous reply without whitelist and rule checks.

## Interaction Model

### TUI-first

The TUI is the main entry point for v1. It should support four primary screens:

1. `/chat`
2. `/inbox`
3. `/monitor`
4. `/reply-queue`

Suggested layout:

```text
+--------------------------------------------------+
| WeChat Ops Copilot                               |
+--------------------------------------------------+
| /chat   /inbox   /monitor   /reply-queue         |
+--------------------------------------------------+
| Left: threads / alerts / rule list               |
| Right: summary / detail / generated reply        |
+--------------------------------------------------+
| Input: ask / approve / reject / send / snooze    |
+--------------------------------------------------+
```

### Screen definitions

#### `/chat`

Free-form operator conversation with the agent.

Examples:

- summarize selected groups
- search recent leads
- ask for trend analysis
- generate reply candidates

#### `/inbox`

Aggregated actionable items:

- high-intent leads
- unanswered messages
- risk keywords
- important moments
- operator follow-up tasks

#### `/monitor`

Rule management and monitoring timeline:

- keyword rules
- group rules
- contact rules
- moments rules
- cooldown status

#### `/reply-queue`

All reply candidates waiting for approval or auto-send execution:

- generated reply
- source context
- matched rule
- send target
- approve/reject/edit actions

## Functional Modules

### 1. Conversation Intelligence

Capabilities:

- summarize group chats
- summarize private chats
- summarize moments
- extract key topics, actions, links, and people
- detect operational signals such as leads, risks, churn, complaints, and repeated FAQ

Output must be structured and action-oriented, not just descriptive.

### 2. Monitoring and Alerts

Capabilities:

- continuous polling of local WeChat data
- rule matching on new content
- alert creation
- deduplication and cooldown
- surfacing alerts into inbox and TUI notifications

Examples of rule types:

- keyword match
- sender/group whitelist match
- moments topic match
- absence of reply within time window
- repeated question pattern

### 3. Semi-Automatic Reply

Capabilities:

- generate reply from matched rule and recent context
- place candidate in reply queue
- auto-send only when rule, whitelist, and safety checks all pass
- record reply audit trail

v1 semi-auto reply is intentionally constrained:

- only for whitelisted groups or contacts
- only for configured rule categories
- only one reply per target per cooldown window

### 4. Operations Inbox

A unified task surface for:

- leads
- follow-ups
- unanswered messages
- complaint/risk alerts
- moments engagement opportunities

The inbox should be queryable and sortable by urgency, rule type, and source.

## Semi-Automatic Reply Safety Model

This is the highest-risk feature and must be hard-gated.

### Required safeguards

1. Default-off auto-send.
2. Whitelist required for all sending targets.
3. Rule-trigger required for all automatic sends.
4. Cooldown window per contact/group.
5. Full audit log.
6. Stoplist for sensitive targets and sensitive keywords.
7. Editable reply before send when running in review-required mode.

### Recommended default modes

1. Suggest-only
2. Approve-then-send
3. Auto-send for strict whitelist + strict rule

The product should ship with mode 2 as the default recommended configuration.

## Technical Architecture

### Layer 1: WeChat data access

Continue to reuse the current project for:

- key extraction
- DB access
- group message retrieval
- moments parsing
- config and health check

Relevant source modules:

- `src/wechat_keys.py`
- `src/wechat_query.py`
- `src/wechat_sns.py`
- `src/wechat_tool.py`
- `src/scan_keys.c`

This layer should remain the source of truth for local WeChat data access.

### Layer 2: Agent orchestration

Use `open-agent-sdk` as the in-process agent loop and tool orchestration layer.

Responsibilities:

- manage multi-turn session state
- expose custom tools that wrap `wechat-toolkit` capabilities
- route natural-language requests to tools
- produce summaries, analyses, alerts, and reply drafts
- optionally use subagents for specialized tasks

### Layer 3: Runtime services

Add a local runtime responsible for:

- polling and incremental indexing
- rule evaluation
- alert generation
- reply queue execution
- local persistence

### Layer 4: Product surface

Start with TUI.

Future Desktop App should reuse:

- the same runtime
- the same local data store
- the same agent/tool layer

## Proposed Repository Structure

```text
wechat-toolkit/
├── src/                         # existing data access layer
├── skills/wechat-toolkit/       # unified skill
├── docs/superpowers/specs/
├── apps/
│   └── ops-tui/
│       ├── package.json
│       └── src/
│           ├── main.ts
│           ├── agent/
│           ├── tools/
│           ├── monitor/
│           ├── reply/
│           ├── storage/
│           └── tui/
└── ...
```

## Tool Interface Design

The TUI agent should not shell out blindly for everything. It should use a controlled tool layer.

Suggested initial tools:

1. `get_recent_sessions`
2. `search_messages`
3. `get_group_messages`
4. `get_daily_digest`
5. `get_moments_timeline`
6. `get_moments_notifications`
7. `get_moments_stats`
8. `health_check`
9. `queue_reply_candidate`
10. `send_reply_candidate`

These tools can initially wrap the existing CLI or Python modules, but should evolve toward direct library calls.

## Data Model

### Local persistent state needed beyond current toolkit

1. `monitor_rules`
2. `alerts`
3. `reply_queue`
4. `reply_audit_log`
5. `target_whitelist`
6. `target_blacklist`
7. `operator_preferences`
8. `conversation_memory`

Storage can start with SQLite in the local app data directory.

## Monitoring Model

The runtime should operate as a local watcher loop:

1. poll WeChat DBs on interval
2. compute new message/moment window
3. evaluate rule set
4. generate alerts
5. generate reply candidates when configured
6. enqueue send job only after safety checks

Polling is acceptable for v1. No need to over-design event hooks into WeChat internals.

## Delivery Plan

### Milestone 1: TUI query and summary

Deliver:

- `ops-tui` scaffold
- chat screen
- custom tools for existing `wechat-toolkit`
- group/private/moments summary flows

Success criteria:

- operator can ask natural-language questions and get usable structured summaries

### Milestone 2: Monitoring and inbox

Deliver:

- rule model
- watcher loop
- alert inbox
- moments/group/private monitoring

Success criteria:

- operator can define rules and see actionable alerts without manual searching

### Milestone 3: Semi-auto reply

Deliver:

- reply queue
- whitelist model
- cooldown and audit log
- manual approve and restricted auto-send modes

Success criteria:

- operator can safely use semi-automatic replies in selected chats/groups

### Milestone 4: Desktop App transition

Deliver:

- UI shell for macOS Desktop App
- reuse runtime and data model from TUI
- preserve TUI as developer/operator power tool

Success criteria:

- product can evolve without rewriting the core system

## Major Risks

1. WeChat updates may break key extraction.
2. Automatic sending is significantly riskier than read-only analysis.
3. TUI UX can degrade if monitoring, inbox, and chat contexts are mixed badly.
4. Overly broad reply rules can create embarrassing or repetitive sends.
5. Polling large datasets without incremental checkpoints can become noisy or slow.

## Risk Mitigation

1. Keep the WeChat data-access layer isolated and testable.
2. Treat reply execution as a separate subsystem with strict gating.
3. Build auditability from day one.
4. Start with group-first workflows and narrow reply categories.
5. Add local checkpoints and dedupe keys for monitoring.

## Open Questions

1. What send mechanism will be used for semi-auto reply on macOS:
   - UI automation
   - AppleScript
   - accessibility automation
   - other bridge
2. Should the TUI run as a foreground app only, or also support a background daemon mode?
3. How much of the current Python layer should be wrapped versus gradually migrated?
4. Should Desktop App be Tauri, Electron, or native macOS later?

## Recommended Next Step

Start implementation with Milestone 1 only:

- scaffold `apps/ops-tui`
- integrate `open-agent-sdk`
- wrap `wechat-toolkit` as tools
- support chat-based summaries for groups, private chats, and moments

Do not start with auto-send implementation. The first product proof should be read-heavy and operator-trust-building.
