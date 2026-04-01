import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import TextInput from 'ink-text-input';
import {
  listActiveAlerts,
  ackAlert,
  dismissAlert,
  countUnresolvedAlerts,
  AlertRow,
  SEVERITY_LABEL,
  SEVERITY_COLOR,
} from '../storage/alerts.js';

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
  const [pendingAction, setPendingAction] = useState<'ack' | 'dismiss' | null>(null);
  const [message, setMessage] = useState('');

  const refreshAlerts = useCallback(() => {
    try {
      const items = listActiveAlerts({ limit: 200 });
      setAlerts(items);
    } catch (error) {
      setMessage(`Error reading alerts: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, []);

  // Load alerts on mount
  React.useEffect(() => {
    refreshAlerts();
  }, [refreshAlerts]);

  // Execute the pending action
  function executeAction() {
    if (pendingAction === null || focusedIndex < 0 || focusedIndex >= alerts.length) {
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
    } else if (input === 'r') {
      // Refresh
      refreshAlerts();
      setMessage('Alerts refreshed');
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
        <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column">
          <Text color="gray">No active alerts — the watcher hasn't found any matches yet.</Text>
          <Text color="gray">Press [r] to refresh, or check the Monitor tab for rule status.</Text>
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
        <Text color="gray">{alerts.length} active · [↑↓] navigate · [a] ack · [d] dismiss · [r] refresh</Text>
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
            {pendingAction === 'ack' ? 'Acknowledge' : 'Dismiss'} alert #{alerts[focusedIndex]?.id}?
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
          <Text color="gray">Press [r] to refresh, or check the Monitor tab for rule status.</Text>
        </Box>
      )}
    </Box>
  );
}
