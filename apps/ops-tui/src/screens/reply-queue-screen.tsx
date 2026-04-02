import React, { useState, useCallback, useMemo } from 'react';
import { Box, Text, useInput } from 'ink';
import SelectInput from 'ink-select-input';
import TextInput from 'ink-text-input';
import {
  listEnrichedReplyQueue,
  approveReply,
  rejectReply,
  sendReply,
  editReplyText,
  updateReplyStatus,
  getReplySafetyInfo,
  getAuditHistory,
  type EnrichedReplyQueueItem,
} from '../storage/reply-queue.js';
import {
  listWhitelist,
  listStoplist,
  getTargetCooldownStatus,
  getReplyMode,
  type SafetyEvaluation,
} from '../storage/safety-gate.js';

function truncate(s: string | null | undefined, max: number): string {
  if (!s) return '';
  return s.length > max ? s.slice(0, max) + '\u2026' : s;
}

function truncateLines(s: string | null | undefined, maxLines: number, maxLineLen: number): string[] {
  if (!s) return [];
  const lines = s.split('\n');
  const result: string[] = [];
  for (let i = 0; i < Math.min(lines.length, maxLines); i++) {
    const line = lines[i];
    result.push(line.length > maxLineLen ? line.slice(0, maxLineLen) + '\u2026' : line);
  }
  if (lines.length > maxLines) result.push('\u2026');
  return result;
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

function severityColor(sev: string | null | undefined): string {
  if (!sev) return 'gray';
  switch (sev.toLowerCase()) {
    case 'critical': return 'redBright';
    case 'high': return 'red';
    case 'medium': return 'yellow';
    case 'low': return 'gray';
    default: return 'gray';
  }
}

type ScreenMode = 'navigate' | 'action-menu' | 'edit-reply' | 'reject-reason' | 'confirm-send' | 'safety-detail';

export function ReplyQueueScreen() {
  const [focusedIndex, setFocusedIndex] = useState(0);
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<ScreenMode>('navigate');
  const [editDraft, setEditDraft] = useState('');
  const [rejectDraft, setRejectDraft] = useState('');
  const [showSafetyInfo, setShowSafetyInfo] = useState(false);
  const [showDetail, setShowDetail] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const items = useMemo(() => listEnrichedReplyQueue({}), [refreshKey]);
  const selectedItem = focusedIndex >= 0 && focusedIndex < items.length ? items[focusedIndex] : null;
  const replyMode = getReplyMode();
  const selectedSafety = useMemo(() => {
    if (!selectedItem) return null;
    return getReplySafetyInfo(selectedItem.id);
  }, [selectedItem?.id, refreshKey]);

  const refresh = useCallback(() => { setRefreshKey(k => k + 1); }, []);
  const showMsg = useCallback((msg: string) => {
    setMessage(msg);
    setTimeout(() => setMessage(''), 4000);
  }, []);
  const navUp = useCallback(() => { setFocusedIndex(p => Math.max(0, p - 1)); }, []);
  const navDown = useCallback(() => { setFocusedIndex(p => Math.min((items.length || 1) - 1, p + 1)); }, [items.length]);

  const handleApprove = useCallback(() => {
    if (!selectedItem) return;
    if (selectedItem.status !== 'draft' && selectedItem.status !== 'pending') {
      showMsg(`Cannot approve: status is '${selectedItem.status}'`);
      return;
    }
    try {
      const result = approveReply(selectedItem.id);
      const passed = result.safetyEval.gates.filter(g => g.passed).length;
      const total = result.safetyEval.gates.length;
      if (result.safetyEval.allowed) {
        showMsg(`\u2713 Approved #${selectedItem.id.slice(0, 8)}, ${passed}/${total} gates pass, ready to send`);
      } else {
        showMsg(`\u2713 Approved but gates not all passed (${passed}/${total}), send will be blocked`);
      }
      refresh();
    } catch (err) {
      showMsg(`Approve failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setMode('navigate');
  }, [selectedItem, showMsg, refresh]);

  const handleReject = useCallback(() => {
    if (!selectedItem) return;
    if (selectedItem.status === 'sent' || selectedItem.status === 'rejected') {
      showMsg(`Cannot reject: status is '${selectedItem.status}'`);
      return;
    }
    try {
      rejectReply(selectedItem.id, rejectDraft || undefined);
      showMsg(`\u2717 Rejected #${selectedItem.id.slice(0, 8)}${rejectDraft ? `: ${truncate(rejectDraft, 40)}` : ''}`);
      setRejectDraft('');
      refresh();
    } catch (err) {
      showMsg(`Reject failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setMode('navigate');
  }, [selectedItem, rejectDraft, showMsg, refresh]);

  const handleSaveEdit = useCallback(() => {
    if (!selectedItem) return;
    try {
      if (!editDraft.trim()) { showMsg('Reply text cannot be empty'); return; }
      editReplyText(selectedItem.id, editDraft);
      showMsg(`Edited reply #${selectedItem.id.slice(0, 8)} (${editDraft.length} chars)`);
      refresh();
    } catch (err) {
      showMsg(`Edit failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setMode('navigate');
  }, [selectedItem, editDraft, showMsg, refresh]);

  const handleCancel = useCallback(() => {
    setMode('navigate');
    setEditDraft('');
    setRejectDraft('');
  }, []);

  const handleSend = useCallback(() => {
    if (!selectedItem) return;
    if (selectedItem.status !== 'approved') {
      showMsg(`Cannot send: status is '${selectedItem.status}' (must be approved)`);
      return;
    }
    try {
      const result = sendReply(selectedItem.id);
      if (result.safetyEval.allowed) {
        showMsg(`\u2705 Sent to ${selectedItem.target_type}:${truncate(selectedItem.target_id, 25)}`);
      } else {
        const failed = result.safetyEval.gates.filter(g => !g.passed);
        showMsg(`\u2717 Send blocked: ${failed.map(g => g.name).join(', ')}`);
      }
      refresh();
    } catch (err) {
      showMsg(`Send failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    setMode('navigate');
  }, [selectedItem, showMsg, refresh]);

  const handleRetry = useCallback(() => {
    if (!selectedItem) return;
    try {
      updateReplyStatus(selectedItem.id, 'pending');
      showMsg(`Retrying #${selectedItem.id.slice(0, 8)}`);
      refresh();
    } catch (err) {
      showMsg(`Retry failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [selectedItem, showMsg, refresh]);

  // Input handling - only active in navigate/confirm/safety/action-menu modes
  useInput((input, key) => {
    if (key.escape) { handleCancel(); return; }
    switch (mode) {
      case 'navigate':
        handleNav(input, key);
        break;
      case 'action-menu':
        // SelectInput handles its own input
        break;
      case 'edit-reply':
      case 'reject-reason':
        // TextInput handles all keys in these modes
        break;
      case 'confirm-send':
        if (input === 'y') { handleSend(); }
        else { setMode('navigate'); }
        break;
      case 'safety-detail':
        if (input === 'q') { setShowSafetyInfo(false); setMode('navigate'); }
        break;
    }
  }, { isActive: mode !== 'edit-reply' && mode !== 'reject-reason' });

  function handleNav(input: string, key: { upArrow?: boolean; downArrow?: boolean; leftArrow?: boolean; rightArrow?: boolean; return?: boolean }) {
    if (key.upArrow || key.leftArrow) { navUp(); return; }
    if (key.downArrow || key.rightArrow) { navDown(); return; }

    switch (input) {
      case 'a':
        if (selectedItem && (selectedItem.status === 'draft' || selectedItem.status === 'pending')) handleApprove();
        else if (selectedItem) showMsg(`Cannot approve: status is '${selectedItem.status}'`);
        break;
      case 'r':
        if (selectedItem && selectedItem.status !== 'sent' && selectedItem.status !== 'rejected') { setMode('reject-reason'); setRejectDraft(''); }
        else if (selectedItem) showMsg(`Cannot reject: status is '${selectedItem.status}'`);
        break;
      case 'e':
        if (selectedItem && selectedItem.status !== 'sent' && selectedItem.status !== 'rejected') { setMode('edit-reply'); setEditDraft(selectedItem.generated_reply); }
        else if (selectedItem) showMsg(`Cannot edit: status is '${selectedItem.status}'`);
        break;
      case 's':
        if (selectedItem?.status === 'approved') setMode('confirm-send');
        else if (selectedItem) showMsg(`Cannot send: status is '${selectedItem.status}'`);
        break;
      case 'i': setShowSafetyInfo(p => !p); break;
      case 'd': setShowDetail(p => !p); break;
      case 'x': if (selectedItem) setMode('action-menu'); break;
      case 'D': if (selectedItem) { setMode('safety-detail'); setShowSafetyInfo(true); } break;
    }
  }

  const actionMenuItems = useMemo(() => {
    if (!selectedItem) return [];
    const arr: Array<{ label: string; value: string }> = [];
    const s = selectedItem.status;
    if (s === 'draft' || s === 'pending') {
      arr.push({ label: '\u2713  Approve', value: 'approve' });
      arr.push({ label: '\u270f  Approve & Edit', value: 'approve-edit' });
    }
    if (s !== 'sent' && s !== 'rejected') arr.push({ label: '\u2717  Reject', value: 'reject' });
    if (s === 'draft' || s === 'pending' || s === 'approved') arr.push({ label: '\u270f  Edit Reply', value: 'edit' });
    if (s === 'approved') arr.push({ label: '\u2705  Send Now', value: 'send' });
    if (s === 'rejected' || s === 'failed') arr.push({ label: '\u21bb  Retry', value: 'retry' });
    arr.push({ label: '\u2139  View Safety Gates', value: 'safety' });
    arr.push({ label: '\u21a9  Cancel', value: 'cancel' });
    return arr;
  }, [selectedItem?.id]);

  function handleActionSelect(item: { label: string; value: string }) {
    setMode('navigate');
    switch (item.value) {
      case 'approve': handleApprove(); break;
      case 'approve-edit':
        handleApprove();
        setTimeout(() => {
          const ref = listEnrichedReplyQueue({});
          const found = ref.find(r => r.id === selectedItem?.id);
          if (found) { setMode('edit-reply'); setEditDraft(found.generated_reply); }
        }, 50);
        break;
      case 'reject': setMode('reject-reason'); setRejectDraft(''); break;
      case 'edit':
        setMode('edit-reply');
        const ref = listEnrichedReplyQueue({});
        const found = ref.find(r => r.id === selectedItem?.id);
        setEditDraft(found?.generated_reply ?? '');
        break;
      case 'send': handleSend(); break;
      case 'retry': handleRetry(); break;
      case 'safety': setMode('safety-detail'); setShowSafetyInfo(true); break;
      case 'cancel': break;
    }
  }

  const pendingCount = items.filter(i => i.status === 'draft' || i.status === 'pending').length;
  const approvedCount = items.filter(i => i.status === 'approved').length;
  const emojiUser = '\uD83D\uDC64';
  const emojiGroup = '\uD83D\uDC65';
  const emojiTick = '\u2705';
  const emojiCheck = '\u2713';
  const emojiCross = '\u2717';
  const emojiWarn = '\u26A0';
  const emojiArrow = '\u25C4';
  const nbsp = '\u00B7';

  return (
    <Box flexDirection="column">
      {/* Header */}
      <Box borderStyle="round" borderColor="green" paddingX={1} paddingY={0} justifyContent="space-between">
        <Text color="green">Reply Queue</Text>
        <Text color="gray">
          {items.length} total {nbsp} {pendingCount} pending {nbsp} {approvedCount} approved {nbsp} mode: {replyMode}
        </Text>
      </Box>

      {/* Hotkey bar */}
      <Box borderStyle="single" borderColor="gray" paddingX={1} paddingY={0}>
        <Text>
          <Text color="cyan">[↑↓]</Text>{' '} nav{' '}
          <Text color="green">[a]</Text>{' '} approve{' '}
          <Text color="red">[r]</Text>{' '} reject{' '}
          <Text color="yellow">[e]</Text>{' '} edit{' '}
          <Text color="green">[s]</Text>{' '} send{' '}
          <Text color="magenta">[x]</Text>{' '} actions{' '}
          <Text color="cyan">[d]</Text>{' '} detail{' '}
          <Text color="cyan">[D]</Text>{' '} gates{' '}
          <Text color="gray">[esc]</Text>{' '} back
        </Text>
      </Box>

      {mode === 'navigate' && (
        <>
          {items.length === 0 ? (
            <Box borderStyle="round" borderColor="gray" paddingX={2} paddingY={1} marginTop={1}>
              <Text color="gray">No reply queue items yet. Replies appear here when monitoring rules generate candidates.</Text>
            </Box>
          ) : (
            <Box flexDirection="column" marginTop={1}>
              {items.map((item, idx) => {
                const isFocused = idx === focusedIndex;
                return (
                  <Box key={item.id} flexDirection="column" paddingLeft={1}
                    borderStyle={isFocused ? 'double' : 'single'}
                    borderColor={isFocused ? 'cyan' : statusColor(item.status)} marginBottom={0}>
                    <Box>
                      <Text color={isFocused ? 'cyan' : 'white'}>{isFocused ? emojiArrow + ' ' : '  '}</Text>
                      <Text color={statusColor(item.status)}>{statusIcon(item.status)}</Text>
                      <Text color="gray"> [{item.status.toUpperCase()}]</Text>
                      <Text color="gray"> {nbsp} </Text>
                      <Text color="whiteBold">{item.rule_display_name}</Text>
                      <Text color="gray"> {nbsp} </Text>
                      <Text color="gray">{item.target_type === 'private' ? emojiUser : emojiGroup} {truncate(item.target_id, 24)}</Text>
                      <Text color="gray"> {nbsp} </Text>
                      <Text dimColor>{timeAgo(item.created_at)}</Text>
                    </Box>
                    <Box paddingLeft={2}>
                      <Text color="gray">Reply: </Text>
                      <Text color="white">{truncate(item.generated_reply, 90)}</Text>
                    </Box>
                    {isFocused && showDetail && (
                      <DetailPanel item={item} safety={selectedSafety} />
                    )}
                  </Box>
                );
              })}
            </Box>
          )}
          {showSafetyInfo && selectedItem && (
            <SafetyInfoCompact item={selectedItem} safety={selectedSafety} />
          )}
        </>
      )}

      {/* Action Menu */}
      {mode === 'action-menu' && selectedItem && (
        <Box flexDirection="column" marginTop={1}>
          <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0}>
            <Text color="magenta">Actions for #{selectedItem.id.slice(0, 8)} [{selectedItem.status.toUpperCase()}]</Text>
          </Box>
          <Box borderStyle="round" borderColor="green" paddingX={1} paddingY={0}>
            <SelectInput items={actionMenuItems} initialIndex={0} onSelect={handleActionSelect} />
          </Box>
        </Box>
      )}

      {/* Inline Edit Reply */}
      {mode === 'edit-reply' && (
        <Box flexDirection="column" marginTop={1}>
          <Box borderStyle="round" borderColor="yellow" paddingX={1} paddingY={0}>
            <Text color="yellow">{emojiCheck} Edit Reply Text</Text>
            <Text color="gray"> (#{selectedItem?.id.slice(0, 8)}) </Text>
            <Text> {nbsp} </Text>
            <Text dimColor>Enter: save, Esc: cancel</Text>
          </Box>
          <Box borderStyle="single" borderColor="gray" paddingX={1} paddingY={0} marginTop={1}>
            <TextInput value={editDraft} onChange={(val: string) => setEditDraft(val)} onSubmit={handleSaveEdit} placeholder="Edit reply text..." />
          </Box>
          <Box><Text color="gray">{editDraft.length} characters</Text></Box>
        </Box>
      )}

      {/* Reject Reason */}
      {mode === 'reject-reason' && (
        <Box flexDirection="column" marginTop={1}>
          <Box borderStyle="round" borderColor="red" paddingX={1} paddingY={0}>
            <Text color="red">{emojiCross} Reject Reply</Text>
            <Text color="gray"> (#{selectedItem?.id.slice(0, 8)}) </Text>
            <Text> {nbsp} </Text>
            <Text dimColor>Enter: confirm, Esc: cancel</Text>
          </Box>
          <Box borderStyle="single" borderColor="gray" paddingX={1} paddingY={0} marginTop={1}>
            <Text color="gray">Reason (optional): </Text>
            <TextInput value={rejectDraft} onChange={(val: string) => setRejectDraft(val)} onSubmit={handleReject} placeholder="e.g. inaccurate or outdated information" />
          </Box>
        </Box>
      )}

      {/* Send Confirm */}
      {mode === 'confirm-send' && selectedItem && (
        <Box flexDirection="column" marginTop={1}>
          <Box borderStyle="round" borderColor="green" paddingX={1} paddingY={0}>
            <Text color="green">Send reply #{selectedItem.id.slice(0, 8)} to {selectedItem.target_type}:{truncate(selectedItem.target_id, 25)}? </Text>
            <Text color="green">[y/Enter] </Text>
            <Text color="red">[Esc] cancel</Text>
          </Box>
          <SafetyGatesPreview item={selectedItem} />
        </Box>
      )}

      {/* Safety Detail Full View */}
      {mode === 'safety-detail' && selectedItem && (
        <SafetyGatesDetail item={selectedItem} onClose={() => { setShowSafetyInfo(false); setMode('navigate'); }} />
      )}

      {/* Status message */}
      {message && (
        <Box marginTop={1}>
          <Text color={message.startsWith(emojiTick) || message.startsWith(emojiCheck) ? 'green' : 'red'}>{message}</Text>
        </Box>
      )}
    </Box>
  );
}

function DetailPanel({ item, safety }: { item: EnrichedReplyQueueItem; safety: ReturnType<typeof getReplySafetyInfo> | null }) {
  const contextLines = truncateLines(item.source_context, 2, 80);
  const emojiUser = '\uD83D\uDC64';
  const emojiGroup = '\uD83D\uDC65';
  const emojiCheck = '\u2713';
  const emojiCross = '\u2717';
  const emojiWarn = '\u26A0';
  const nbsp = '\u00B7';
  return (
    <Box flexDirection="column" paddingLeft={2}>
      <Box>
        <Text color="gray">Trigger: </Text>
        <Text color="magenta">{item.rule_display_name}</Text>
        {item.alert_severity && <><Text color="gray"> {nbsp} </Text><Text color={severityColor(item.alert_severity)}>{item.alert_severity.toUpperCase()}</Text></>}
      </Box>
      <Box>
        <Text color="gray">Sender: </Text>
        <Text color="white">{item.alert_sender_name ?? '(unknown)'}</Text>
        <Text color="gray"> {nbsp} </Text>
        <Text color="gray">Source: </Text>
        <Text color="gray">{item.alert_source_type ?? item.target_type}</Text>
        {item.alert_source_name && <><Text color="gray"> {nbsp} </Text><Text color="white">{item.alert_source_name}</Text></>}
        {item.alert_severity && item.alert_severity.toLowerCase() === 'critical' && <><Text color="gray"> {nbsp} </Text><Text color="redBright">{emojiWarn} URGENT</Text></>}
      </Box>
      {item.alert_content && (
        <Box>
          <Text color="gray">Alert: </Text>
          <Text color="white">{truncate(item.alert_content, 100)}</Text>
        </Box>
      )}
      <Box>
        <Text color="gray">Target: </Text>
        <Text>{item.target_type === 'private' ? emojiUser + ' Contact' : emojiGroup + ' Group'} </Text>
        <Text color="white">{item.target_id}</Text>
      </Box>
      {contextLines.length > 0 && (
        <Box flexDirection="column">
          <Text color="gray">Context:</Text>
          {contextLines.map((line, i) => <Text key={i} dimColor>  {line}</Text>)}
        </Box>
      )}
      <Box>
        <Text color="gray">Full reply: </Text>
        <Text color="white">{truncate(item.generated_reply, 120)}</Text>
      </Box>
      {safety && (
        <Box>
          <Text color="gray">Safety: </Text>
          {safety.safetyEval.allowed ? <Text color="green">{emojiCheck} All gates pass</Text> : <Text color="yellow">Awaiting approval</Text>}
        </Box>
      )}
      <Box flexDirection="column">
        <Text color="gray">Audit:</Text>
        {getAuditHistory(item.id).slice(-5).map((entry) => (
          <Text key={entry.id} dimColor>
            {'  '}[{entry.action}] {truncate(entry.detail ?? `${entry.actor}`, 80)}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

function SafetyInfoCompact({ item, safety }: { item: EnrichedReplyQueueItem | null; safety: ReturnType<typeof getReplySafetyInfo> | null }) {
  if (!item || !safety) return null;
  const cooldown = safety.safetyEval.cooldownInfo;
  const onCooldown = cooldown?.isOnCooldown;
  const wl = listWhitelist();
  const sl = listStoplist();
  const nbsp = '\u00B7';
  return (
    <Box borderStyle="round" borderColor="magenta" paddingX={1} paddingY={0} marginTop={1} flexDirection="column">
      <Text color="magenta">Safety Overview (mode: {safety.safetyEval.replyMode})</Text>
      <Box>
        <Text color="green">Whitelist: {wl.length} entries</Text>
        <Text color="gray"> {nbsp} </Text>
        <Text color="red">Stoplist: {sl.length} entries</Text>
      </Box>
      <Box>
        <Text color="gray">Cooldown: </Text>
        {onCooldown ? <Text color="yellow">Active ({cooldown?.remainingSeconds}s remaining)</Text> : <Text color="green">Clear</Text>}
      </Box>
      {item.status === 'approved' && safety.safetyEval.allowed && <Box><Text color="green">All safety gates passed - ready to send</Text></Box>}
      {item.status === 'approved' && !safety.safetyEval.allowed && <Box><Text color="red">Safety gates would block sending</Text></Box>}
    </Box>
  );
}

function SafetyGatesPreview({ item }: { item: EnrichedReplyQueueItem }) {
  const safety = getReplySafetyInfo(item.id);
  const nbsp = '\u00B7';
  return (
    <Box flexDirection="column" paddingLeft={1} marginTop={1}>
      <Text color="magenta">Safety Gates Preview:</Text>
      {safety.safetyEval.gates.map(g => (
        <Box key={g.name}>
          <Text color={g.passed ? 'green' : 'red'}>  {g.passed ? '\u2713' : '\u2717'} {g.name}: </Text>
          <Text dimColor>{truncate(g.reason, 80)}</Text>
        </Box>
      ))}
    </Box>
  );
}

function SafetyGatesDetail({ item, onClose }: { item: EnrichedReplyQueueItem; onClose: () => void }) {
  const safety = getReplySafetyInfo(item.id);
  const nbsp = '\u00B7';
  return (
    <Box flexDirection="column" marginTop={1}>
      <Box borderStyle="double" borderColor="magenta" paddingX={1} paddingY={0}>
        <Text color="magenta">Safety Gates Detail (Esc/Enter to close)</Text>
      </Box>
      <Box flexDirection="column" paddingLeft={1}>
        <Text color="white">Reply: {truncate(item.generated_reply, 80)}</Text>
        <Text color="gray">Target: {item.target_type}:{truncate(item.target_id, 24)}</Text>
        <Text color="gray">Mode: {safety.safetyEval.replyMode}</Text>
      </Box>
      <Box flexDirection="column" paddingLeft={1} marginTop={1}>
        {safety.safetyEval.gates.length === 0 && <Text color="yellow">  Gate evaluation will occur at send time</Text>}
        {safety.safetyEval.gates.map(g => (
          <Box key={g.name}>
            <Text color={g.passed ? 'green' : 'red'}>  [{g.name.padEnd(18)}] {g.passed ? '\u2713' : '\u2717'} </Text>
            <Text color={g.passed ? 'green' : 'red'}>{g.reason}</Text>
          </Box>
        ))}
      </Box>
      {safety.safetyEval.cooldownInfo && (
        <Box paddingLeft={1} marginTop={1}>
          <Text color="gray">Cooldown: </Text>
          {safety.safetyEval.cooldownInfo.isOnCooldown
            ? <Text color="yellow">Active ({safety.safetyEval.cooldownInfo.remainingSeconds}s remaining)</Text>
            : <Text color="green">Clear</Text>}
        </Box>
      )}
      <Box paddingLeft={1} marginTop={1}>
        <Text color="gray">Result: </Text>
        {safety.safetyEval.allowed
          ? <Text color="green">ALLOWED (all gates pass)</Text>
          : <Text color="red">BLOCKED (some gates failed)</Text>}
      </Box>
    </Box>
  );
}
