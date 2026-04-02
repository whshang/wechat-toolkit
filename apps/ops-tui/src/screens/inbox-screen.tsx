import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  listActiveAlerts,
  ackAlert,
  ackAlerts,
  dismissAlert,
  dismissAlerts,
  AlertRow,
  SEVERITY_LABEL,
  SEVERITY_COLOR,
} from '../storage/alerts.js';
import { VALID_RULE_TYPES, RULE_TYPE_LABEL, type RuleType } from '../storage/monitor-rules.js';

// ─── Helpers ──────────────────────────────────────────────────────────────

function truncate(s: string | null | undefined, max: number): string {
  if (!s) return '';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

function timeAgo(ts: string | null): string {
  if (!ts) return '';
  const created = new Date(ts.replace(' ', 'T') + 'Z');
  const now = new Date();
  const diffMs = now.getTime() - created.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${diffDay}d ago`;
}

function sourceTypeIcon(t: string): string {
  switch (t) {
    case 'group': return '👥';
    case 'private': return '👤';
    case 'moments': return '📸';
    default: return '❓';
  }
}

type SeverityFilter = 'all' | 'critical' | 'high' | 'medium' | 'low';
type SourceFilter = 'all' | 'group' | 'private' | 'moments';
type RuleFilter = 'all' | RuleType;
type StatusFilter = 'active' | 'new' | 'acked';
type SortMode = 'severity' | 'source' | 'rule' | 'newest';

const SEVERITY_FILTERS: SeverityFilter[] = ['all', 'critical', 'high', 'medium', 'low'];
const SOURCE_FILTERS: SourceFilter[] = ['all', 'group', 'private', 'moments'];
const RULE_FILTERS: RuleFilter[] = ['all', ...VALID_RULE_TYPES];
const STATUS_FILTERS: StatusFilter[] = ['active', 'new', 'acked'];
const SORT_MODES: SortMode[] = ['severity', 'source', 'rule', 'newest'];

function cycleValue<T>(values: T[], current: T): T {
  const idx = values.indexOf(current);
  return values[(idx + 1) % values.length] ?? values[0];
}

function severityFilterLabel(value: SeverityFilter): string {
  return value === 'all' ? 'all' : (SEVERITY_LABEL[value] ?? value);
}

function sourceFilterLabel(value: SourceFilter): string {
  return value === 'all' ? 'all' : value;
}

function ruleFilterLabel(value: RuleFilter): string {
  return value === 'all' ? 'all' : (RULE_TYPE_LABEL[value] ?? value);
}

function statusFilterLabel(value: StatusFilter): string {
  switch (value) {
    case 'active': return 'all-active';
    case 'new': return 'new';
    case 'acked': return 'acked';
    default: return value;
  }
}

/**
 * Group alerts by urgency (severity) for display.
 * Returns ordered sections: critical, high, medium, low.
 */
function groupBySeverity(alerts: AlertRow[]): Map<string, AlertRow[]> {
  const grouped = new Map<string, AlertRow[]>();
  const order = ['critical', 'high', 'medium', 'low'];
  for (const key of order) grouped.set(key, []);

  for (const a of alerts) {
    const bucket = (a.severity && grouped.has(a.severity))
      ? a.severity
      : 'medium';
    grouped.get(bucket)!.push(a);
  }

  // Remove empty buckets
  for (const [key, arr] of grouped) {
    if (arr.length === 0) grouped.delete(key);
  }

  return grouped;
}

// ─── Inbox Screen ─────────────────────────────────────────────────────────

export function InboxScreen() {
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [actionMode, setActionMode] = useState<'navigate' | 'confirm'>('navigate');
  const [pendingAction, setPendingAction] = useState<'ack' | 'dismiss' | 'ack-all' | 'dismiss-all' | null>(null);
  const [message, setMessage] = useState('');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [ruleFilter, setRuleFilter] = useState<RuleFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [sortMode, setSortMode] = useState<SortMode>('severity');

  const refreshAlerts = useCallback(() => {
    try {
      const items = listActiveAlerts({
        limit: 200,
        severity: severityFilter === 'all' ? undefined : severityFilter,
        source_type: sourceFilter === 'all' ? undefined : sourceFilter,
        alert_type: ruleFilter === 'all' ? undefined : ruleFilter,
        status: statusFilter,
        sort_by: sortMode,
      });
      setAlerts(items);
      setFocusedIndex((prev) => Math.max(0, Math.min(prev, Math.max(0, items.length - 1))));
    } catch (error) {
      setMessage(`Error reading alerts: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, [ruleFilter, severityFilter, sortMode, sourceFilter, statusFilter]);

  // Load alerts on mount
  React.useEffect(() => {
    refreshAlerts();
  }, [refreshAlerts]);

  // Execute the pending action
  function executeAction() {
    if (pendingAction === null) {
      setActionMode('navigate');
      setPendingAction(null);
      return;
    }

    if (pendingAction === 'ack-all' || pendingAction === 'dismiss-all') {
      const filter = {
        severity: severityFilter === 'all' ? undefined : severityFilter,
        source_type: sourceFilter === 'all' ? undefined : sourceFilter,
        alert_type: ruleFilter === 'all' ? undefined : ruleFilter,
        status: statusFilter,
      } as const;
      const changed = pendingAction === 'ack-all' ? ackAlerts(filter) : dismissAlerts(filter);
      setMessage(
        changed > 0
          ? `${pendingAction === 'ack-all' ? 'Acknowledged' : 'Dismissed'} ${changed} queue item(s)`
          : `No queue items changed for ${pendingAction === 'ack-all' ? 'ack' : 'dismiss'}-all`,
      );
      refreshAlerts();
      setActionMode('navigate');
      setPendingAction(null);
      return;
    }

    if (focusedIndex < 0 || focusedIndex >= alerts.length) {
      setActionMode('navigate');
      setPendingAction(null);
      return;
    }

    const target = alerts[focusedIndex];
    const success = pendingAction === 'ack' ? ackAlert(target.id) : dismissAlert(target.id);

    if (success) {
      setMessage(
        `Alert ${target.id} ${pendingAction === 'ack' ? 'acknowledged' : 'dismissed'}`,
      );
      refreshAlerts();
      // Adjust focus if needed
      setFocusedIndex((prev) => Math.max(0, Math.min(prev, alerts.length - 2)));
    } else {
      setMessage(`Failed to ${pendingAction} alert ${target.id}`);
    }

    setActionMode('navigate');
    setPendingAction(null);
  }

  function cancelAction() {
    setActionMode('navigate');
    setPendingAction(null);
  }

  useInput((input, key) => {
    // Ignore if user is in setup or other modes that capture input
    if (actionMode === 'confirm') {
      if (input === 'y' || key.rightArrow) {
        executeAction();
      } else if (input === 'n' || key.escape) {
        cancelAction();
      }
      return;
    }

    // Navigate
    if (key.escape) {
      setFocusedIndex(0);
      return;
    }

    if (key.rightArrow) {
      // Focus on selected alert
      return;
    }

    if (key.upArrow) {
      setFocusedIndex((prev) => Math.max(0, prev - 1));
    } else if (key.downArrow) {
      setFocusedIndex((prev) => Math.min(alerts.length - 1, prev + 1));
    } else if (input === 'a') {
      // Acknowledge
      if (alerts.length > 0 && focusedIndex >= 0 && focusedIndex < alerts.length) {
        setPendingAction('ack');
        setActionMode('confirm');
      }
    } else if (input === 'd') {
      // Dismiss
      if (alerts.length > 0 && focusedIndex >= 0 && focusedIndex < alerts.length) {
        setPendingAction('dismiss');
        setActionMode('confirm');
      }
    } else if (input === 'A') {
      if (alerts.length > 0) {
        setPendingAction('ack-all');
        setActionMode('confirm');
      }
    } else if (input === 'D') {
      if (alerts.length > 0) {
        setPendingAction('dismiss-all');
        setActionMode('confirm');
      }
    } else if (input === 'r') {
      // Refresh
      refreshAlerts();
      setMessage('Alerts refreshed');
    } else if (input === 's') {
      const next = cycleValue(SEVERITY_FILTERS, severityFilter);
      setSeverityFilter(next);
      setMessage(`Severity filter: ${severityFilterLabel(next)}`);
    } else if (input === 'o') {
      const next = cycleValue(SOURCE_FILTERS, sourceFilter);
      setSourceFilter(next);
      setMessage(`Source filter: ${sourceFilterLabel(next)}`);
    } else if (input === 't') {
      const next = cycleValue(RULE_FILTERS, ruleFilter);
      setRuleFilter(next);
      setMessage(`Rule filter: ${ruleFilterLabel(next)}`);
    } else if (input === 'f') {
      const next = cycleValue(STATUS_FILTERS, statusFilter);
      setStatusFilter(next);
      setMessage(`Status filter: ${statusFilterLabel(next)}`);
    } else if (input === 'p') {
      const next = cycleValue(SORT_MODES, sortMode);
      setSortMode(next);
      setMessage(`Sort mode: ${next}`);
    }
  }, { isActive: true });

  // ─── Render ───────────────────────────────────────────────────────────

  if (alerts.length === 0 && message) {
    return (
      <Box flexDirection="column" gap={1}>
        <Box borderStyle="round" borderColor="blue" paddingX={1} paddingY={0}>
          <Text color="blue">Inbox</Text>
        </Box>
        <Text color="gray">{message}</Text>
        <Text color="gray">
          Filters: status={statusFilterLabel(statusFilter)} · severity={severityFilterLabel(severityFilter)} · source={sourceFilterLabel(sourceFilter)} · rule={ruleFilterLabel(ruleFilter)} · sort={sortMode}
        </Text>
        <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column">
          <Text color="gray">No active alerts — the watcher hasn't found any matches yet.</Text>
          <Text color="gray">Press [r] refresh · [f] status · [s] severity · [o] source · [t] rule · [p] sort.</Text>
        </Box>
      </Box>
    );
  }

  const grouped = groupBySeverity(alerts);

  const sectionLabels: Record<string, { label: string; color: string }> = {
    critical: { label: 'CRITICAL', color: 'redBright' },
    high: { label: 'HIGH', color: 'red' },
    medium: { label: 'MEDIUM', color: 'yellow' },
    low: { label: 'LOW', color: 'gray' },
  };

  let absoluteIndex = 0;

  return (
    <Box flexDirection="column">
      {/* Header */}
      <Box borderStyle="round" borderColor="blue" paddingX={1} paddingY={0} justifyContent="space-between">
        <Text color="blue">Inbox</Text>
        <Text color="gray">{alerts.length} items · [↑↓] navigate · [a/d] single · [A/D] bulk · [r] refresh · [f/s/o/t] filter · [p] sort</Text>
      </Box>

      <Box marginTop={1}>
        <Text color="gray">Queue:</Text>
        <Text> status=</Text>
        <Text color="blue">{statusFilterLabel(statusFilter)}</Text>
        <Text color="gray"> · </Text>
        <Text> severity=</Text>
        <Text color="yellow">{severityFilterLabel(severityFilter)}</Text>
        <Text color="gray"> · </Text>
        <Text>source=</Text>
        <Text color="cyan">{sourceFilterLabel(sourceFilter)}</Text>
        <Text color="gray"> · </Text>
        <Text>rule=</Text>
        <Text color="magenta">{ruleFilterLabel(ruleFilter)}</Text>
        <Text color="gray"> · </Text>
        <Text>sort=</Text>
        <Text color="green">{sortMode}</Text>
      </Box>

      {/* Alert list grouped by severity */}
      {[...grouped.entries()].map(([severity, items]) => {
        const meta = sectionLabels[severity] ?? { label: severity, color: 'gray' };
        const sectionStart = absoluteIndex;
        const sectionItems = items.map((alert) => {
          const idx = absoluteIndex++;
          const isSelected = idx === focusedIndex;
          const statusIcon = alert.status === 'acked' ? '✓' : '•';
          const severityColor = SEVERITY_COLOR[alert.severity] ?? 'gray';

          return (
            <React.Fragment key={alert.id}>
              <Box
                flexDirection="column"
                paddingLeft={1}
                borderStyle={isSelected ? 'double' : 'single'}
                borderColor={isSelected ? 'cyan' : severityColor}
              >
                <Box>
                  <Text color={isSelected ? 'cyan' : 'whiteBold'}>
                    {isSelected ? '▸ ' : '  '}
                  </Text>
                  <Text color={severityColor}>{statusIcon}</Text>
                  <Text color={severityColor}> {SEVERITY_LABEL[alert.severity] ?? alert.severity}</Text>
                  <Text color="gray"> · </Text>
                  <Text>{sourceTypeIcon(alert.source_type)} {alert.source_type}</Text>
                  {alert.source_name && (
                    <>
                      <Text color="gray"> · </Text>
                      <Text color="white">{truncate(alert.source_name, 25)}</Text>
                    </>
                  )}
                  <Text color="gray"> · </Text>
                  <Text dimColor>{timeAgo(alert.created_at)}</Text>
                </Box>
                <Box paddingLeft={2}>
                  <Text color="gray">Rule: </Text>
                  <Text color="magenta">{alert.alert_type}</Text>
                  <Text color="gray">#{alert.rule_id}</Text>
                  <Text color="gray"> · Sender: </Text>
                  <Text>{alert.sender_name ?? alert.sender_id ?? '?'}</Text>
                </Box>
                <Box paddingLeft={2}>
                  <Text color="gray">Msg: </Text>
                  <Text color="white">{truncate(alert.content, 100)}</Text>
                </Box>
              </Box>
            </React.Fragment>
          );
        });

        return (
          <Box flexDirection="column" key={severity} marginTop={1}>
            <Box>
              <Text color={meta.color} bold>
                ── {meta.label} ({items.length}) ──
              </Text>
            </Box>
            {sectionItems}
          </Box>
        );
      })}

      {/* Confirmation prompt */}
      {actionMode === 'confirm' && pendingAction && (
        <Box marginTop={1} borderStyle="round" borderColor={pendingAction === 'dismiss' ? 'red' : 'green'} paddingX={1} paddingY={0}>
          <Text>
            {pendingAction === 'ack' && `Acknowledge alert #${alerts[focusedIndex]?.id}?`}
            {pendingAction === 'dismiss' && `Dismiss alert #${alerts[focusedIndex]?.id}?`}
            {pendingAction === 'ack-all' && `Acknowledge all ${alerts.length} visible queue item(s)?`}
            {pendingAction === 'dismiss-all' && `Dismiss all ${alerts.length} visible queue item(s)?`}
          </Text>
          <Text color="green"> [y] confirm</Text>
          <Text color="red"> [n] cancel</Text>
        </Box>
      )}

      {/* Status message */}
      {message && (
        <Box marginTop={1}>
          <Text color="green">{message}</Text>
        </Box>
      )}

      {/* Empty state when no active alerts */}
      {alerts.length === 0 && (
        <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <Text color="gray">No active alerts.</Text>
          <Text color="gray">Press [r] refresh · [f] status · [s] severity · [o] source · [t] rule · [p] sort.</Text>
        </Box>
      )}
    </Box>
  );
}
