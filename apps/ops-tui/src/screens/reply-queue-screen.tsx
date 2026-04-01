import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import { listReplyQueue, getReplyQueueById, updateReplyStatus, approveReply, sendReply } from '../storage/reply-queue.js';
import { listWhitelist, listStoplist, getTargetCooldownStatus as getCooldown, getReplyMode } from '../storage/safety-gate.js';

function truncate(s: string | null | undefined, max: number): string {
  if (!s) return '';
  return s.length > max ? s.slice(0, max) + '\u2026' : s;
}

function timeAgo(ts: string | null): string {
  if (!ts) return '';
  const createdTs = ts.includes('T') ? new Date(ts).getTime() : new Date(ts.replace(' ', 'T') + 'Z').getTime();
  const now = new Date().getTime();
  const diffMs = now - createdTs;
  const diffMin = Math.floor(diffMs / 60000);
  const diffHr = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHr / 24);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${diffDay}d ago`;
}

function statusColor(status: string): string {
  switch (status) {
    case 'approved': return 'greenBright';
    case 'sent': return 'green';
    case 'draft': return 'yellow';
    case 'pending': return 'cyan';
    case 'rejected': return 'red';
    case 'failed': return 'redBright';
    default: return 'gray';
  }
}

function statusIcon(status: string): string {
  switch (status) {
    case 'sent': return '\u2705';
    case 'approved': return '\u2713';
    case 'rejected': return '\u2717';
    case 'draft': return '\u25CB';
    case 'pending': return '\u25D4';
    case 'failed': return '!';
    default: return '?';
  }
}

export function ReplyQueueScreen() {
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [message, setMessage] = useState('');
  const [actionMode, setActionMode] = useState<'navigate' | 'confirm'>('navigate');
  const [pendingAction, setPendingAction] = useState<'approve' | 'reject' | 'send' | null>(null);
  const [showSafetyInfo, setShowSafetyInfo] = useState(false);

  const refresh = useCallback(() => {
    try {
      // Force re-render by updating message — React will re-read from DB
      setMessage('Queue refreshed');
    } catch {
      setMessage('Refreshed');
    }
  }, []);

  useInput((input, key) => {
    if (actionMode === 'confirm') {
      if (input === 'y' || key.rightArrow) {
        executeAction(pendingAction!);
        setActionMode('navigate');
        setPendingAction(null);
      } else if (input === 'n' || key.escape) {
        setActionMode('navigate');
        setPendingAction(null);
      }
      return;
    }

    const items = listReplyQueue({ limit: 200 });

    if (actionMode !== 'navigate') return;

    if (key.upArrow) {
      setFocusedIndex((prev) => Math.max(0, prev - 1));
    } else if (key.downArrow) {
      setFocusedIndex((prev) => Math.min(items.length - 1, prev + 1));
    } else if (input === 'a') {
      if (items.length > 0 && focusedIndex >= 0 && focusedIndex < items.length) {
        const item = items[focusedIndex];
        if (item.status === 'draft' || item.status === 'pending') {
          setPendingAction('approve');
          setActionMode('confirm');
        } else {
          setMessage(`Cannot approve: status is '${item.status}'`);
        }
      }
    } else if (input === 'r') {
      if (items.length > 0 && focusedIndex >= 0 && focusedIndex < items.length) {
        const item = items[focusedIndex];
        if (item.status !== 'sent' && item.status !== 'rejected') {
          setPendingAction('reject');
          setActionMode('confirm');
        } else {
          setMessage(`Cannot reject: status is '${item.status}'`);
        }
      }
    } else if (input === 's') {
      if (items.length > 0 && focusedIndex >= 0 && focusedIndex < items.length) {
        const item = items[focusedIndex];
        if (item.status === 'approved') {
          try {
            const result = sendReply(item.id);
            if (result.safetyEval.allowed) {
              setMessage(`Reply sent to ${item.target_type}:${item.target_id}`);
            } else {
              const failed = result.safetyEval.gates.filter(g => !g.passed);
              setMessage(`Send blocked: ${failed.map(g => g.name).join(', ')}`);
            }
            refresh();
          } catch (err) {
            setMessage(`Send failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        } else {
          setMessage(`Cannot send: status is '${item.status}', must be 'approved' first`);
        }
      }
    } else if (input === 'i') {
      setShowSafetyInfo((prev) => !prev);
    } else if (input === 'q') {
      setMessage('Refreshed');
      refresh();
    }
  }, { isActive: true });

  function executeAction(action: 'approve' | 'reject' | 'send') {
    if (action === null || focusedIndex < 0) return;
    const items = listReplyQueue({ limit: 200 });
    const item = items[focusedIndex];
    if (!item) return;

    try {
      if (action === 'approve') {
        const result = approveReply(item.id);
        const passed = result.safetyEval.gates.filter(g => g.passed).length;
        const total = result.safetyEval.gates.length;
        setMessage(`Approved ${item.id.slice(0, 8)}... (${passed}/${total} gates passed, mode: ${result.safetyEval.replyMode})`);
      } else if (action === 'reject') {
        updateReplyStatus(item.id, 'rejected');
        setMessage(`Rejected ${item.id.slice(0, 8)}...`);
      }
      refresh();
      setFocusedIndex((prev) => Math.max(0, Math.min(prev, items.length - 2)));
    } catch (err) {
      setMessage(`Action failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    setActionMode('navigate');
    setPendingAction(null);
  }

  const items = listReplyQueue({ limit: 200 });

  // Safety info summary
  const whitelist = listWhitelist();
  const stoplist = listStoplist();
  const replyMode = getReplyMode();

  return (
    <Box flexDirection="column">
      {/* Header */}
      <Box borderStyle="round" borderColor="green" paddingX={1} paddingY={0} justifyContent="space-between">
        <Text color="green">Reply Queue</Text>
        <Text color="gray">
          {items.length} items \u00B7 mode: {replyMode} \u00B7 [\u2191\u2193] nav \u00B7 [a] approve \u00B7 [s] send \u00B7 [r] reject \u00B7 [i] safety info
        </Text>
      </Box>

      {/* Safety gate status bar */}
      <Box borderStyle="round" borderColor="yellow" paddingX={1} paddingY={0}>
        <Text color="yellow">\uD83D\uDD12 Safety Gates: </Text>
        <Text color="cyan">whitelist({whitelist.length}) </Text>
        <Text color="gray">\u00B7 </Text>
        <Text color="red">stoplist({stoplist.length}) </Text>
        <Text color="gray">\u00B7 </Text>
        <Text color="cyan">cooldown </Text>
        <Text color="gray">\u00B7 </Text>
        <Text color="cyan">keywords </Text>
        <Text color="gray">\u00B7 </Text>
        <Text color="magenta">mode: {replyMode}</Text>
      </Box>

      {/* Reply items */}
      {items.length === 0 ? (
        <Box borderStyle="round" borderColor="gray" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <Text color="gray">No reply queue items yet.</Text>
          <Text color="gray">Replies will appear here when monitoring rules generate candidates.</Text>
        </Box>
      ) : (
        <Box flexDirection="column" marginTop={1}>
          {items.map((item, idx) => {
            const isFocused = idx === focusedIndex;
            return (
              <React.Fragment key={item.id}>
                <Box
                  flexDirection="column"
                  paddingLeft={1}
                  borderStyle={isFocused ? 'double' : 'single'}
                  borderColor={isFocused ? 'cyan' : statusColor(item.status)}
                  marginBottom={0}
                >
                  <Box>
                    <Text color={isFocused ? 'cyan' : 'whiteBold'}>
                      {isFocused ? '\u25B8 ' : '  '}
                    </Text>
                    <Text color={statusColor(item.status)}>{statusIcon(item.status)}</Text>
                    <Text color="whiteBold"> {item.id.slice(0, 8)}</Text>
                    <Text color="gray"> \u00B7 </Text>
                    <Text color="gray">{item.target_type}:{truncate(item.target_id, 30)}</Text>
                    <Text color="gray"> \u00B7 </Text>
                    <Text color={statusColor(item.status)} bold>{item.status.toUpperCase()}</Text>
                    <Text color="gray"> \u00B7 </Text>
                    <Text dimColor>{timeAgo(item.created_at)}</Text>
                    {item.sent_at && (
                      <>
                        <Text color="gray"> \u00B7 sent: </Text>
                        <Text color="green">{timeAgo(item.sent_at)}</Text>
                      </>
                    )}
                  </Box>
                  <Box paddingLeft={2}>
                    <Text color="gray">Reply: </Text>
                    <Text color="white">{truncate(item.generated_reply, 80)}</Text>
                  </Box>
                  {item.source_context && (
                    <Box paddingLeft={2}>
                      <Text color="gray">Context: </Text>
                      <Text dimColor>{truncate(item.source_context, 60)}</Text>
                    </Box>
                  )}
                </Box>
              </React.Fragment>
            );
          })}
        </Box>
      )}

      {/* Safety info detail panel */}
      {showSafetyInfo && (
        <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} flexDirection="column" marginTop={1}>
          <Text color="magenta" bold>Safety Gate Status</Text>
          <Box>
            <Text color="cyan">\u2022 Whitelisted targets: </Text>
            <Text color="white">{whitelist.length}</Text>
          </Box>
          {whitelist.length > 0 && (
            <Box paddingLeft={2} flexDirection="column">
              {whitelist.slice(0, 5).map((w) => (
                <Text key={w.id} dimColor>  {w.target_type}: {w.target_name ?? w.target_id}</Text>
              ))}
            </Box>
          )}
          <Box>
            <Text color="red">\u2022 Stoplisted targets: </Text>
            <Text color="white">{stoplist.length}</Text>
          </Box>
          {stoplist.length > 0 && (
            <Box paddingLeft={2} flexDirection="column">
              {stoplist.slice(0, 5).map((s) => (
                <Text key={s.id} dimColor>  {s.target_type}: {s.target_name ?? s.target_id} ({s.reason})</Text>
              ))}
            </Box>
          )}
          <Box>
            <Text color="white">\u2022 Reply mode: </Text>
            <Text color="green" bold>{replyMode}</Text>
          </Box>
          {focusedIndex >= 0 && focusedIndex < items.length && (() => {
            const item = items[focusedIndex];
            const wlType = item.target_type === 'private' ? 'contact' : item.target_type;
            const cooldown = getCooldown(wlType, item.target_id);
            return (
              <Box flexDirection="column" paddingLeft={1}>
                <Text color="white">\u2022 Selected target cooldown: </Text>
                {cooldown.isOnCooldown ? (
                  <Text color="yellow">  ON COOLDOWN ({cooldown.remainingSeconds}s remaining), last sent: {cooldown.lastSendAt ?? 'never'}</Text>
                ) : (
                  <Text color="green">  Clear (never sent or cooldown expired)</Text>
                )}
              </Box>
            );
          })()}
        </Box>
      )}

      {/* Confirmation prompt */}
      {actionMode === 'confirm' && pendingAction && (
        <Box marginTop={1} borderStyle="round" borderColor={pendingAction === 'reject' ? 'red' : 'green'} paddingX={1} paddingY={0}>
          <Text>
            {pendingAction === 'approve' ? 'Approve' : 'Reject'} reply #{items[focusedIndex]?.id.slice(0, 8)}?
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
    </Box>
  );
}
