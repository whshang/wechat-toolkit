import React, { useState, useCallback, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import Spinner from 'ink-spinner';
import TextInput from 'ink-text-input';
import {
  listRules,
  getRuleById,
  addRule,
  editRule,
  deleteRule,
  toggleRule,
  resetMatchCount,
  getCooldownStatus,
  getRuleTimeline,
  getRecentEvents,
  VALID_RULE_TYPES,
  RULE_TYPE_LABEL,
  type MonitorRule,
  type MonitorTimelineEvent,
  type RuleType,
} from '../storage/monitor-rules.js';

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

function truncate(s: string | null | undefined, max: number): string {
  if (!s) return '';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function timeAgo(ts: string | null | undefined): string {
  if (!ts) return 'never';
  const created = new Date(ts.replace(' ', 'T') + 'Z');
  const now = new Date();
  const diffMs = now.getTime() - created.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${diffDay}d ago`;
}

function formatConfigSummary(rule: MonitorRule): string {
  const cfg = rule.config as Record<string, unknown>;
  switch (rule.type) {
    case 'keyword_match': {
      const kw = Array.isArray(cfg.keywords) ? cfg.keywords as string[] : [];
      return kw.length > 0 ? `keywords: ${kw.slice(0, 3).join(', ')}${kw.length > 3 ? '…' : ''}` : '—';
    }
    case 'sender_match': {
      const s = Array.isArray(cfg.senders) ? cfg.senders as string[] : [];
      return s.length > 0 ? `${s.length} sender(s)` : '—';
    }
    case 'group_match': {
      const g = Array.isArray(cfg.group_ids) ? cfg.group_ids as string[] : [];
      return g.length > 0 ? `${g.length} group(s)` : '—';
    }
    case 'moments_topic': {
      const t = Array.isArray(cfg.topics) ? cfg.topics as string[] : [];
      return t.length > 0 ? t.slice(0, 3).join(', ') : '—';
    }
    case 'no_reply_timeout': {
      const to = cfg.timeout_seconds as number;
      return to ? `${Math.floor(to / 60)}m timeout` : '—';
    }
    case 'repeated_question': {
      const ws = cfg.window_seconds as number;
      const mo = cfg.min_occurrences as number;
      return ws && mo ? `${mo}x in ${Math.floor(ws / 60)}m` : '—';
    }
    default:
      return '—';
  }
}

function cooldownLabel(rule: MonitorRule): { text: string; color: string } {
  const cd = getCooldownStatus(rule);
  if (cd.inCooldown && cd.remainingSeconds !== null) {
    return {
      text: `cooldown ${cd.remainingSeconds}s`,
      color: 'yellow',
    };
  }
  if (cd.remainingSeconds === null) {
    return { text: `no cooldown`, color: 'gray' };
  }
  return { text: `cooldown OK`, color: 'green' };
}

// ────────────────────────────────────────────────────────────────────────────
// Sub-Screens (inner components)
// ────────────────────────────────────────────────────────────────────────────

/** Mode selector for adding a new rule: pick a type first. */
function AddModeTypePicker(props: {
  onSelect: (ruleType: RuleType) => void;
  onBack: () => void;
}) {
  const [focusedIdx, setFocusedIdx] = useState(0);

  useInput((_input, key) => {
    if (key.upArrow) setFocusedIdx((i) => Math.max(0, i - 1));
    else if (key.downArrow) setFocusedIdx((i) => Math.min(VALID_RULE_TYPES.length - 1, i + 1));
    else if (key.return) props.onSelect(VALID_RULE_TYPES[focusedIdx]);
    else if (key.escape) props.onBack();
  }, { isActive: true });

  return (
    <Box flexDirection="column">
      <Text color="cyan" bold>  Select Rule Type:</Text>
      {VALID_RULE_TYPES.map((rt, i) => (
        <Text key={rt} color={i === focusedIdx ? 'cyan' : 'gray'}>
          {i === focusedIdx ? '▸ ' : '  '}{RULE_TYPE_LABEL[rt]}
        </Text>
      ))}
      <Box marginTop={1}>
        <Text color="gray">[↑↓] navigate · [enter] select · [esc] cancel</Text>
      </Box>
    </Box>
  );
}

/** Form for filling in rule config params. */
function AddModeConfigForm(props: {
  ruleType: RuleType;
  onSave: (config: Record<string, unknown>) => void;
  onBack: () => void;
}) {
  const { ruleType } = props;
  const fields = getFieldsForType(ruleType);

  const [formValues, setFormValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map(f => [f.key, f.default ?? ''])),
  );
  const [focusedFieldIdx, setFocusedFieldIdx] = useState(0);
  const [textInput, setTextInput] = useState(fields[0]?.default ?? '');
  const [error, setError] = useState('');

  useInput((_input, key) => {
    if (key.escape) { props.onBack(); return; }
    if (key.upArrow) {
      setFocusedFieldIdx((i) => {
        const next = Math.max(0, i - 1);
        setTextInput(formValues[fields[next].key] ?? '');
        return next;
      });
    } else if (key.downArrow) {
      setFocusedFieldIdx((i) => {
        const next = Math.min(fields.length - 1, i + 1);
        setTextInput(formValues[fields[next].key] ?? '');
        return next;
      });
    } else if (key.return) {
      // Update current field value
      const field = fields[focusedFieldIdx];
      setFormValues(prev => ({ ...prev, [field.key]: textInput }));
      // If last field, try to save
      if (focusedFieldIdx >= fields.length - 1) {
        trySave({ ...formValues, [field.key]: textInput });
        return;
      }
      // Otherwise move to next
      setFocusedFieldIdx((i) => {
        const next = Math.min(fields.length - 1, i + 1);
        setTextInput(formValues[fields[next].key] ?? '');
        return next;
      });
    }
  }, { isActive: true });

  function trySave(values: Record<string, string>) {
    try {
      const config = buildConfigFromValues(ruleType, values);
      props.onSave(config);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Box flexDirection="column">
      <Text color="cyan" bold>  Add Rule — {RULE_TYPE_LABEL[ruleType]}</Text>
      {error && <Text color="red">  Error: {truncate(error, 60)}</Text>}
      {fields.map((field, idx) => (
        <Box key={field.key} paddingLeft={1}>
          <Text color={idx === focusedFieldIdx ? 'cyan' : 'gray'}>
            {idx === focusedFieldIdx ? '▸ ' : '  '}{field.label}: {idx === focusedFieldIdx ? '' : truncate(formValues[field.key] ?? '', 40)}
          </Text>
          {idx === focusedFieldIdx && (
            <Box flexGrow={1}>
              <TextInput
                value={textInput}
                onChange={setTextInput}
                placeholder={field.placeholder ?? ''}
              />
            </Box>
          )}
        </Box>
      ))}
      <Box marginTop={1} paddingLeft={1}>
        <Text color="gray">[↑↓] navigate · [enter] next/save · [esc] cancel</Text>
      </Box>
    </Box>
  );
}

/** Inline editor for an existing rule's config */
function EditModeConfigForm(props: {
  rule: MonitorRule;
  onSave: (config: Record<string, unknown>) => void;
  onBack: () => void;
}) {
  const fields = getFieldsForType(props.rule.type);
  const existingConfig = props.rule.config as Record<string, unknown>;

  const [formValues, setFormValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map(f => {
      const val = existingConfig[f.key];
      if (Array.isArray(val)) return [f.key, (val as string[]).join(', ')];
      return [f.key, String(val ?? f.default ?? '')];
    })),
  );
  const [focusedFieldIdx, setFocusedFieldIdx] = useState(0);
  const [textInput, setTextInput] = useState(
    fields[0] ? formValues[fields[0].key] : ''
  );
  const [error, setError] = useState('');

  useInput((_input, key) => {
    if (key.escape) { props.onBack(); return; }
    if (key.upArrow) {
      setFocusedFieldIdx((i) => {
        const next = Math.max(0, i - 1);
        setTextInput(formValues[fields[next].key] ?? '');
        return next;
      });
    } else if (key.downArrow) {
      setFocusedFieldIdx((i) => {
        const next = Math.min(fields.length - 1, i + 1);
        setTextInput(formValues[fields[next].key] ?? '');
        return next;
      });
    } else if (key.return) {
      const field = fields[focusedFieldIdx];
      setFormValues(prev => ({ ...prev, [field.key]: textInput }));
      if (focusedFieldIdx >= fields.length - 1) {
        trySave({ ...formValues, [field.key]: textInput });
        return;
      }
      setFocusedFieldIdx((i) => {
        const next = Math.min(fields.length - 1, i + 1);
        setTextInput(formValues[fields[next].key] ?? '');
        return next;
      });
    }
  }, { isActive: true });

  function trySave(values: Record<string, string>) {
    try {
      const config = buildConfigFromValues(props.rule.type, values);
      props.onSave(config);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Box flexDirection="column">
      <Text color="yellow" bold>  Edit Rule #{props.rule.id} — {RULE_TYPE_LABEL[props.rule.type]}</Text>
      {error && <Text color="red">  Error: {truncate(error, 60)}</Text>}
      {fields.map((field, idx) => (
        <Box key={field.key} paddingLeft={1}>
          <Text color={idx === focusedFieldIdx ? 'cyan' : 'gray'}>
            {idx === focusedFieldIdx ? '▸ ' : '  '}{field.label}: {idx === focusedFieldIdx ? '' : truncate(formValues[field.key] ?? '', 40)}
          </Text>
          {idx === focusedFieldIdx && (
            <Box flexGrow={1}>
              <TextInput
                value={textInput}
                onChange={setTextInput}
                placeholder={field.placeholder ?? ''}
              />
            </Box>
          )}
        </Box>
      ))}
      <Box marginTop={1} paddingLeft={1}>
        <Text color="gray">[↑↓] navigate · [enter] next/save · [esc] cancel</Text>
      </Box>
    </Box>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Form definition helpers
// ────────────────────────────────────────────────────────────────────────────

interface FormFieldDef {
  key: string;
  label: string;
  placeholder?: string;
  default?: string;
}

function getFieldsForType(ruleType: RuleType): FormFieldDef[] {
  switch (ruleType) {
    case 'keyword_match':
      return [
        { key: 'keywords', label: 'Keywords (comma-sep)', placeholder: 'urgent,help,important' },
      ];
    case 'sender_match':
      return [
        { key: 'senders', label: 'Senders (comma-sep wxid)', placeholder: 'wxid_abc123,wxid_def456' },
      ];
    case 'group_match':
      return [
        { key: 'group_ids', label: 'Groups (comma-sep)', placeholder: 'xxx@chatroom,yyy@chatroom' },
      ];
    case 'moments_topic':
      return [
        { key: 'topics', label: 'Topics (comma-sep)', placeholder: 'AI,gpt,llm' },
      ];
    case 'no_reply_timeout':
      return [
        { key: 'timeout_seconds', label: 'Timeout (seconds)', placeholder: '600' },
      ];
    case 'repeated_question':
      return [
        { key: 'window_seconds', label: 'Window (seconds)', placeholder: '300' },
        { key: 'min_occurrences', label: 'Min Occurrences', placeholder: '3' },
      ];
  }
}

function buildConfigFromValues(ruleType: RuleType, values: Record<string, string>): Record<string, unknown> {
  switch (ruleType) {
    case 'keyword_match': {
      const keywords = (values.keywords || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (keywords.length === 0) throw new Error('At least one keyword required');
      return { keywords };
    }
    case 'sender_match': {
      const senders = (values.senders || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (senders.length === 0) throw new Error('At least one sender required');
      return { senders };
    }
    case 'group_match': {
      const group_ids = (values.group_ids || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (group_ids.length === 0) throw new Error('At least one group ID required');
      return { group_ids };
    }
    case 'moments_topic': {
      const topics = (values.topics || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      if (topics.length === 0) throw new Error('At least one topic required');
      return { topics };
    }
    case 'no_reply_timeout': {
      const timeout_seconds = Number(values.timeout_seconds);
      if (!timeout_seconds || timeout_seconds <= 0) throw new Error('Positive timeout required');
      return { timeout_seconds };
    }
    case 'repeated_question': {
      const window_seconds = Number(values.window_seconds);
      const min_occurrences = Number(values.min_occurrences);
      if (!window_seconds || window_seconds <= 0) throw new Error('Positive window required');
      if (!min_occurrences || min_occurrences < 2) throw new Error('Min occurrences >= 2');
      return { window_seconds, min_occurrences };
    }
  }
}

// ────────────────────────────────────────────────────────────────────────────
// Main MonitorScreen component
// ────────────────────────────────────────────────────────────────────────────

export type MonitorMode =
  | 'idle'
  | 'add-type'
  | 'add-config'
  | 'edit-config'
  | 'confirm-delete'
  | 'confirm-reset'
  | 'confirm-toggle-off'
  | 'show-timeline';

export function MonitorScreen() {
  const [rules, setRules] = useState<MonitorRule[]>([]);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [mode, setMode] = useState<MonitorMode>('idle');
  const [pendingAddType, setPendingAddType] = useState<RuleType | null>(null);
  const [editingRule, setEditingRule] = useState<MonitorRule | null>(null);
  const [message, setMessage] = useState('');
  const [timelineRuleId, setTimelineRuleId] = useState<number | null>(null);
  const [timelineEvents, setTimelineEvents] = useState<MonitorTimelineEvent[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(() => {
    try {
      const items = listRules();
      setRules(items);
      // keep focusedIndex in bounds
      setFocusedIndex(prev => {
        if (prev >= items.length) return Math.max(0, items.length - 1);
        return prev;
      });
    } catch (error) {
      setMessage(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, []);

  // Load rules on mount
  useEffect(() => { refresh(); }, [refresh]);

  // Periodic refresh every 15 seconds
  useEffect(() => {
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  // Global keyboard handler for navigate mode
  useInput((input, key) => {
    if (mode !== 'idle') return;

    if (key.upArrow) {
      setFocusedIndex(i => Math.max(0, i - 1));
    } else if (key.downArrow) {
      setFocusedIndex(i => Math.min(rules.length - 1, i + 1));
    } else if (input === 'a' && rules.length >= 0) {
      setMode('add-type');
      setPendingAddType(null);
    } else if (input === 't' && rules.length > 0 && focusedIndex >= 0) {
      const rule = rules[focusedIndex];
      if (rule.enabled) {
        setMode('confirm-toggle-off');
      } else {
        // Enable immediately
        const updated = toggleRule(rule.id, true);
        if (updated) {
          setMessage(`Rule #${updated.id} enabled`);
          refresh();
        }
      }
    } else if (input === 'e' && rules.length > 0 && focusedIndex >= 0) {
      setEditingRule(rules[focusedIndex]);
      setMode('edit-config');
    } else if (input === 'd' && rules.length > 0 && focusedIndex >= 0) {
      setMode('confirm-delete');
    } else if (input === 'x' && rules.length > 0 && focusedIndex >= 0) {
      setMode('confirm-reset');
    } else if (input === 'v' && rules.length > 0 && focusedIndex >= 0) {
      const rule = rules[focusedIndex];
      setLoading(true);
      try {
        const events = getRuleTimeline(rule.id, 15);
        setTimelineEvents(events);
        setTimelineRuleId(rule.id);
        setMode('show-timeline');
      } catch (err: unknown) {
        setMessage(`Timeline error: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoading(false);
      }
    } else if (input === 'r') {
      refresh();
      setMessage('Rules refreshed');
    } else if (input === 'g') {
      setLoading(true);
      try {
        const events = getRecentEvents(15);
        setTimelineEvents(events);
        setTimelineRuleId(null);
        setMode('show-timeline');
      } catch (err: unknown) {
        setMessage(`Events error: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setLoading(false);
      }
    }
  }, { isActive: true });

  // Confirmation & timeline keyboard handlers
  useInput((input, key) => {
    // Confirmation modes (delete, reset, toggle-off)
    if (mode === 'confirm-delete' || mode === 'confirm-reset' || mode === 'confirm-toggle-off') {
      if (input === 'y') {
        if (mode === 'confirm-delete') handleDelete();
        else if (mode === 'confirm-reset') handleReset();
        else if (mode === 'confirm-toggle-off') handleToggleConfirm();
      } else if (key.escape) {
        cancelMode();
      }
      return;
    }
    // Timeline view
    if (mode === 'show-timeline') {
      if (key.escape) {
        cancelMode();
      }
      return;
    }
  }, { isActive: true });


  // ─── Actions ──────────────────────────────────────────────────────────

  function handleAddSave(config: Record<string, unknown>) {
    if (!pendingAddType) return;
    try {
      const newRule = addRule(pendingAddType, config);
      setMessage(`Rule #${newRule.id} created (${RULE_TYPE_LABEL[newRule.type]})`);
      refresh();
    } catch (err: unknown) {
      setMessage(`Create failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setMode('idle');
    setPendingAddType(null);
  }

  function handleEditSave(config: Record<string, unknown>) {
    if (!editingRule) return;
    try {
      const updated = editRule(editingRule.id, { config });
      if (updated) {
        setMessage(`Rule #${updated.id} updated`);
        refresh();
      }
    } catch (err: unknown) {
      setMessage(`Edit failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setMode('idle');
    setEditingRule(null);
  }

  function handleDelete() {
    if (rules.length === 0 || focusedIndex < 0) { setMode('idle'); return; }
    const target = rules[focusedIndex];
    const removed = deleteRule(target.id);
    if (removed) {
      setMessage(`Rule #${target.id} deleted (${RULE_TYPE_LABEL[target.type]})`);
      refresh();
    } else {
      setMessage('Delete failed');
    }
    setMode('idle');
  }

  function handleReset() {
    if (rules.length === 0 || focusedIndex < 0) { setMode('idle'); return; }
    const target = rules[focusedIndex];
    const updated = resetMatchCount(target.id);
    if (updated) {
      setMessage(`Rule #${updated.id} match count reset`);
      refresh();
    }
    setMode('idle');
  }

  function handleToggleConfirm() {
    if (rules.length === 0 || focusedIndex < 0) { setMode('idle'); return; }
    const target = rules[focusedIndex];
    const updated = toggleRule(target.id, false);
    if (updated) {
      setMessage(`Rule #${updated.id} disabled`);
      refresh();
    }
    setMode('idle');
  }

  // Cancel any mode
  function cancelMode() {
    setMode('idle');
    setPendingAddType(null);
    setEditingRule(null);
  }

  // ─── Render confirmations modals ──────────────────────────────────────

  function renderConfirmation() {
    if (mode === 'confirm-delete' && rules[focusedIndex]) {
      const rule = rules[focusedIndex];
      return (
        <Box borderStyle="round" borderColor="red" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <Text color="red" bold>Delete Rule #{rule.id}?</Text>
          <Text color="white">Type: {RULE_TYPE_LABEL[rule.type]}</Text>
          <Text color="white">Config: {truncate(formatConfigSummary(rule), 50)}</Text>
          <Box gap={1} marginTop={1}>
            <Text color="green">[y] confirm delete</Text>
            <Text color="red">[esc] cancel</Text>
          </Box>
        </Box>
      );
    }
    if (mode === 'confirm-reset' && rules[focusedIndex]) {
      const rule = rules[focusedIndex];
      return (
        <Box borderStyle="round" borderColor="yellow" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <Text color="yellow" bold>Reset match count for Rule #{rule.id}?</Text>
          <Text color="white">Current matches: {rule.match_count}</Text>
          <Box gap={1} marginTop={1}>
            <Text color="green">[y] confirm</Text>
            <Text color="red">[esc] cancel</Text>
          </Box>
        </Box>
      );
    }
    if (mode === 'confirm-toggle-off' && rules[focusedIndex]) {
      const rule = rules[focusedIndex];
      return (
        <Box borderStyle="round" borderColor="yellow" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <Text color="yellow" bold>Disable Rule #{rule.id}?</Text>
          <Text color="white">Type: {RULE_TYPE_LABEL[rule.type]}</Text>
          <Box gap={1} marginTop={1}>
            <Text color="green">[y] confirm</Text>
            <Text color="red">[esc] cancel</Text>
          </Box>
        </Box>
      );
    }
    return null;
  }

  // Timeline / events view
  function renderTimeline() {
    const isGlobal = timelineRuleId === null;
    return (
      <Box flexDirection="column" marginTop={1}>
        <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} justifyContent="space-between">
          <Text color="magenta" bold>{isGlobal ? 'Recent Events (All Rules)' : `Timeline for Rule #${timelineRuleId}`}</Text>
          <Text color="gray">[{timelineEvents.length} events] · [esc] back</Text>
        </Box>
        {loading ? (
          <Box gap={1}>
            <Text color="magenta"><Spinner type="dots" /></Text>
            <Text color="magenta">Loading...</Text>
          </Box>
        ) : timelineEvents.length === 0 ? (
          <Text color="gray">  No events recorded yet.</Text>
        ) : (
          timelineEvents.map((evt, i) => (
            <Box key={evt.id} paddingLeft={1} flexDirection="column">
              <Box>
                <Text color="gray">  {i === 0 ? '▸' : ' '} </Text>
                <Text dimColor>{timeAgo(evt.created_at)}</Text>
                <Text color="gray"> · rule #{evt.rule_id}</Text>
                <Text color="gray"> · {evt.source_type}</Text>
                {evt.sender_name && <Text color="gray"> · {truncate(evt.sender_name, 15)}</Text>}
              </Box>
              <Box paddingLeft={2}>
                <Text color="cyan">{truncate(evt.content, 80)}</Text>
              </Box>
            </Box>
          ))
        )}
      </Box>
    );
  }

  // ─── Main render ──────────────────────────────────────────────────────

  // No rules yet, no modals open
  if (rules.length === 0 && mode === 'idle' && !loading) {
    return (
      <Box flexDirection="column" gap={1}>
        <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} justifyContent="space-between">
          <Text color="magenta">Monitor Rules</Text>
          <Text color="gray">[a] add rule · [r] refresh</Text>
        </Box>
        <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column">
          <Text color="gray">No monitor rules configured.</Text>
          <Text color="gray">Press [a] to create your first rule, or [r] to reload.</Text>
        </Box>
        {message && (
          <Box marginTop={1}>
            <Text color="green">{truncate(message, 80)}</Text>
          </Box>
        )}
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      {/* Header */}
      <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} justifyContent="space-between">
        <Text color="magenta">Monitor Rules</Text>
        <Text color="gray">{rules.length} rules · [↑↓] navigate · [a] add · [e] edit · [d] delete · [t] toggle · [x] reset · [v] timeline · [g] global events · [r] refresh</Text>
      </Box>

      {/* Rules list */}
      {rules.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          {rules.map((rule, idx) => {
            const isSelected = idx === focusedIndex;
            const statusColor = rule.enabled ? 'green' : 'gray';
            const statusText = rule.enabled ? 'active' : 'disabled';
            const cooldown = cooldownLabel(rule);
            const typeColor = isSelected ? 'cyanBright' : (rule.enabled ? 'magenta' : 'gray');

            return (
              <Box
                key={rule.id}
                flexDirection="column"
                paddingLeft={1}
                borderStyle={isSelected ? 'double' : 'single'}
                borderColor={isSelected ? 'cyan' : 'gray'}
                marginTop={idx > 0 ? 1 : 0}
              >
                {/* Row 1: id, type, status */}
                <Box>
                  <Text color={isSelected ? 'cyan' : 'whiteBold'}>
                    {isSelected ? '▸ ' : '  '}
                  </Text>
                  <Text color={typeColor} bold>#{rule.id}</Text>
                  <Text color="gray">  </Text>
                  <Text color={typeColor}>{RULE_TYPE_LABEL[rule.type]}</Text>
                  <Text color="gray"> · </Text>
                  <Text color={statusColor}>{statusText}</Text>
                  <Text color="gray"> · </Text>
                  <Text color="gray">matches: {rule.match_count}</Text>
                  <Text color="gray"> · </Text>
                  <Text color={cooldown.color}>{cooldown.text}</Text>
                </Box>
                {/* Row 2: config summary */}
                <Box paddingLeft={2}>
                  <Text color="gray">Config: </Text>
                  <Text color="white">{truncate(formatConfigSummary(rule), 65)}</Text>
                </Box>
                {/* Row 3: timestamps */}
                <Box paddingLeft={2}>
                  <Text color="gray">Created: {rule.created_at?.slice(0, 19)}</Text>
                  <Text color="gray"> · Last triggered: {timeAgo(rule.last_triggered_at)}</Text>
                </Box>
              </Box>
            );
          })}
        </Box>
      )}

      {/* Confirmation dialogs */}
      {renderConfirmation()}

      {/* Add mode: type picker */}
      {mode === 'add-type' && (
        <Box borderStyle="round" borderColor="cyan" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <AddModeTypePicker
            onSelect={(ruleType) => {
              setPendingAddType(ruleType);
              setMode('add-config');
            }}
            onBack={cancelMode}
          />
        </Box>
      )}

      {/* Add mode: config form */}
      {mode === 'add-config' && pendingAddType && (
        <Box borderStyle="round" borderColor="cyan" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <AddModeConfigForm
            ruleType={pendingAddType}
            onSave={handleAddSave}
            onBack={() => setMode('add-type')}
          />
        </Box>
      )}

      {/* Edit mode */}
      {mode === 'edit-config' && editingRule && (
        <Box borderStyle="round" borderColor="yellow" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <EditModeConfigForm
            rule={editingRule}
            onSave={handleEditSave}
            onBack={cancelMode}
          />
        </Box>
      )}

      {/* Timeline / events view */}
      {mode === 'show-timeline' && renderTimeline()}

      {/* Status message */}
      {message && (
        <Box marginTop={1}>
          <Text color="green">{truncate(message, 100)}</Text>
        </Box>
      )}

      {/* Loading indicator */}
      {loading && (
        <Box gap={1} marginTop={1}>
          <Text color="magenta"><Spinner type="dots" /></Text>
          <Text color="magenta">Loading...</Text>
        </Box>
      )}
    </Box>
  );
}
