import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Brain,
  Clock,
  Loader2,
  CheckCircle2,
  AlertCircle,
  PauseCircle,
  ChevronDown,
  ChevronRight,
  FileText,
  Wrench,
  Zap,
  Settings,
  Square,
  TimerOff,
} from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface MemoryAgentRun {
  id: string;
  session_id: string;
  status: 'running' | 'completed' | 'aborted' | 'error';
  trigger: 'timer' | 'manual';
  context_message_count: number;
  files_updated: string;
  reasoning: string;
  final_output: string;
  error?: string | null;
  started_at: number;
  completed_at?: number | null;
  created_at: number;
  updated_at: number;
  isRunning?: boolean;
}

export interface MemoryAgentTiming {
  enabled: boolean;
  intervalMs: number;
  lastInputAt: number | null;
  nextRunAt: number | null;
  pending: boolean;
  running: boolean;
}

export interface MemoryAgentSettings {
  enabled: boolean;
  intervalMinutes: number;
}

interface MemoryMessage {
  id: string;
  role: string;
  content: string;
  reasoning?: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: string;
  created_at: number;
}

interface MemoryActivity {
  id: string;
  tool_call_id: string;
  tool_name: string;
  args_json: string;
  result_json: string;
  status: string;
  created_at: number;
  updated_at: number;
}

interface MemoryRunDetail {
  run: MemoryAgentRun;
  messages: MemoryMessage[];
  activities: MemoryActivity[];
}

interface MemoryAgentModalProps {
  sessionId: string;
  isOpen: boolean;
  onClose: () => void;
  onOpenSettings?: () => void;
}

const DEFAULT_SETTINGS: MemoryAgentSettings = { enabled: true, intervalMinutes: 15 };
const DEFAULT_TIMING: MemoryAgentTiming = {
  enabled: true,
  intervalMs: 15 * 60 * 1000,
  lastInputAt: null,
  nextRunAt: null,
  pending: false,
  running: false,
};

function fmtDuration(start: number, end?: number | null): string {
  const ms = Math.max(0, (end || Date.now()) - start);
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes}m ${rest}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function fmtClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function fmtTime(value: number | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function parseFilesUpdated(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function mergeDetail(prev: MemoryRunDetail | null, incoming: MemoryRunDetail): MemoryRunDetail {
  if (!prev) return incoming;
  const messageMap = new Map(prev.messages.map((m) => [m.id, m]));
  for (const message of incoming.messages) {
    const existing = messageMap.get(message.id);
    if (!existing) {
      messageMap.set(message.id, message);
      continue;
    }
    messageMap.set(message.id, {
      ...existing,
      ...message,
      content:
        (message.content || '').length >= (existing.content || '').length
          ? message.content
          : existing.content,
      reasoning:
        (message.reasoning || '').length >= (existing.reasoning || '').length
          ? message.reasoning
          : existing.reasoning,
    });
  }
  const activityMap = new Map(prev.activities.map((a) => [a.id, a]));
  for (const activity of incoming.activities) {
    activityMap.set(activity.id, { ...activityMap.get(activity.id), ...activity });
  }
  return {
    run: incoming.run,
    messages: [...messageMap.values()].sort((a, b) => a.created_at - b.created_at),
    activities: [...activityMap.values()].sort((a, b) => a.created_at - b.created_at),
  };
}

function statusIcon(status: MemoryAgentRun['status']) {
  if (status === 'running') return <Loader2 size={12} className="spin" />;
  if (status === 'completed') return <CheckCircle2 size={12} />;
  if (status === 'aborted') return <PauseCircle size={12} />;
  return <AlertCircle size={12} />;
}

export const MemoryAgentModal: React.FC<MemoryAgentModalProps> = ({
  sessionId,
  isOpen,
  onClose,
  onOpenSettings,
}) => {
  const [settings, setSettings] = useState<MemoryAgentSettings>(DEFAULT_SETTINGS);
  const [timing, setTiming] = useState<MemoryAgentTiming>(DEFAULT_TIMING);
  const [runs, setRuns] = useState<MemoryAgentRun[]>([]);
  const [detail, setDetail] = useState<MemoryRunDetail | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reasoningExpanded, setReasoningExpanded] = useState(true);
  const [toolsExpanded, setToolsExpanded] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedRunIdRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const outputEndRef = useRef<HTMLDivElement | null>(null);

  const setSelection = (runId: string | null) => {
    selectedRunIdRef.current = runId;
    setSelectedRunId(runId);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [isOpen]);

  useEffect(() => {
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.settings) {
        setSettings({
          enabled: Boolean(detail.settings.enabled),
          intervalMinutes:
            Number(detail.settings.intervalMinutes) || DEFAULT_SETTINGS.intervalMinutes,
        });
      }
    };
    window.addEventListener(
      'mythgram:memory-agent-settings-updated',
      onSettings as EventListener
    );
    return () =>
      window.removeEventListener(
        'mythgram:memory-agent-settings-updated',
        onSettings as EventListener
      );
  }, []);

  const fetchRunDetail = async (runId: string) => {
    try {
      const res = await fetch(`/api/memory-agent/runs/${encodeURIComponent(runId)}`);
      const data = await res.json();
      if (!data?.ok) return;
      if (selectedRunIdRef.current !== runId) return;
      setDetail((prev) =>
        mergeDetail(prev, {
          run: data.run,
          messages: Array.isArray(data.messages) ? data.messages : [],
          activities: Array.isArray(data.activities) ? data.activities : [],
        })
      );
    } catch {
      // keep the streaming view
    }
  };

  const selectRun = (run: MemoryAgentRun) => {
    setSelection(run.id);
    setDetail((prev) => (prev?.run.id === run.id ? prev : { run, messages: [], activities: [] }));
    void fetchRunDetail(run.id);
  };

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: any = null;

    setLoading(true);

    const applyPayloadToDetail = (
      payload: any,
      updater: (detail: MemoryRunDetail) => MemoryRunDetail
    ) => {
      const runId = payload?.runId;
      if (runId && selectedRunIdRef.current !== runId) return;
      setDetail((prev) => (prev ? updater(prev) : prev));
    };

    const connect = () => {
      if (cancelled) return;
      es = new EventSource(
        `/api/sessions/${encodeURIComponent(sessionId)}/memory-agent/stream`
      );

      es.addEventListener('memory_agent_snapshot', (e: MessageEvent) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(e.data);
          if (data.settings) {
            setSettings({
              enabled: Boolean(data.settings.enabled),
              intervalMinutes:
                Number(data.settings.intervalMinutes) || DEFAULT_SETTINGS.intervalMinutes,
            });
          }
          if (data.timing) setTiming(data.timing);
          if (Array.isArray(data.runs)) {
            setRuns(data.runs);
            const activeRun = data.runs.find(
              (run: MemoryAgentRun) => run.status === 'running' && run.isRunning
            );
            activeRunIdRef.current = activeRun?.id || null;
            if (data.activeRun?.run) {
              if (!selectedRunIdRef.current) setSelection(data.activeRun.run.id);
              if (selectedRunIdRef.current === data.activeRun.run.id) {
                setDetail((prev) =>
                  mergeDetail(prev, {
                    run: data.activeRun.run,
                    messages: Array.isArray(data.activeRun.messages)
                      ? data.activeRun.messages
                      : [],
                    activities: Array.isArray(data.activeRun.activities)
                      ? data.activeRun.activities
                      : [],
                  })
                );
              }
            } else if (!selectedRunIdRef.current && data.runs.length > 0) {
              const first = data.runs[0];
              setSelection(first.id);
              setDetail({ run: first, messages: [], activities: [] });
              void fetchRunDetail(first.id);
            }
          }
        } finally {
          setLoading(false);
        }
      });

      es.addEventListener('memory_timer', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        if (evt?.payload?.settings) {
          setSettings({
            enabled: Boolean(evt.payload.settings.enabled),
            intervalMinutes:
              Number(evt.payload.settings.intervalMinutes) || DEFAULT_SETTINGS.intervalMinutes,
          });
        }
        if (evt?.payload?.timing) setTiming(evt.payload.timing);
      });

      es.addEventListener('memory_run_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const run = evt?.payload?.run as MemoryAgentRun;
        if (!run) return;
        if (evt?.payload?.timing) setTiming(evt.payload.timing);
        setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
        activeRunIdRef.current = run.id;
        setSelection(run.id);
        setDetail({ run, messages: [], activities: [] });
      });

      const finishRun = (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const run = evt?.payload?.run as MemoryAgentRun;
        if (!run) return;
        if (evt?.payload?.timing) setTiming(evt.payload.timing);
        setRuns((prev) => {
          const exists = prev.some((r) => r.id === run.id);
          return exists
            ? prev.map((r) => (r.id === run.id ? run : r))
            : [run, ...prev];
        });
        if (activeRunIdRef.current === run.id) activeRunIdRef.current = null;
        setDetail((prev) => (prev && prev.run.id === run.id ? { ...prev, run } : prev));
      };
      es.addEventListener('memory_run_done', finishRun);
      es.addEventListener('memory_run_error', finishRun);

      es.addEventListener('assistant_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const payload = evt?.payload || {};
        applyPayloadToDetail(payload, (prev) => {
          if (prev.messages.some((m) => m.id === payload.messageId)) return prev;
          return {
            ...prev,
            messages: [
              ...prev.messages,
              {
                id: payload.messageId,
                role: 'assistant',
                content: '',
                reasoning: '',
                created_at: Date.now(),
              },
            ],
          };
        });
      });

      es.addEventListener('assistant_delta', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const payload = evt?.payload || {};
        applyPayloadToDetail(payload, (prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === payload.messageId
              ? { ...m, content: (m.content || '') + (payload.delta || '') }
              : m
          ),
        }));
      });

      es.addEventListener('assistant_reasoning', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const payload = evt?.payload || {};
        applyPayloadToDetail(payload, (prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === payload.messageId
              ? { ...m, reasoning: (m.reasoning || '') + (payload.delta || '') }
              : m
          ),
        }));
      });

      es.addEventListener('assistant_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const payload = evt?.payload || {};
        applyPayloadToDetail(payload, (prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === payload.messageId
              ? {
                  ...m,
                  content: payload.content ?? m.content,
                  reasoning: payload.reasoning ?? m.reasoning,
                }
              : m
          ),
        }));
      });

      es.addEventListener('tool_call_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const payload = evt?.payload || {};
        applyPayloadToDetail(payload, (prev) => {
          if (prev.activities.some((a) => a.id === payload.activityId)) return prev;
          return {
            ...prev,
            activities: [
              ...prev.activities,
              {
                id: payload.activityId,
                tool_call_id: payload.toolCallId || '',
                tool_name: payload.toolName || 'tool',
                args_json: JSON.stringify(payload.args ?? {}),
                result_json: '',
                status: 'running',
                created_at: Date.now(),
                updated_at: Date.now(),
              },
            ],
          };
        });
      });

      es.addEventListener('tool_call_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const payload = evt?.payload || {};
        applyPayloadToDetail(payload, (prev) => ({
          ...prev,
          activities: prev.activities.map((a) =>
            a.id === payload.activityId
              ? {
                  ...a,
                  result_json: JSON.stringify(payload.result ?? {}),
                  status: payload.status || 'completed',
                  updated_at: Date.now(),
                }
              : a
          ),
        }));
      });

      es.onerror = () => {
        if (!cancelled) {
          es?.close();
          reconnectTimer = setTimeout(connect, 2000);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [isOpen, sessionId]);

  const visibleMessages = useMemo(
    () => (detail?.messages || []).filter((m) => m.role !== 'user'),
    [detail]
  );

  const streamingReasoning = useMemo(
    () =>
      visibleMessages
        .map((m) => (m.reasoning || '').trim())
        .filter(Boolean)
        .join('\n\n'),
    [visibleMessages]
  );

  const streamingOutput = useMemo(() => {
    for (let i = visibleMessages.length - 1; i >= 0; i--) {
      const message = visibleMessages[i];
      if (message.role === 'assistant' && (message.content || '').trim()) {
        return message.content;
      }
    }
    return '';
  }, [visibleMessages]);

  const activeRun = detail?.run || null;
  const isLive = activeRun?.status === 'running';
  const shownReasoning =
    activeRun && !isLive
      ? activeRun.reasoning || streamingReasoning
      : streamingReasoning;
  const shownOutput =
    activeRun && !isLive
      ? activeRun.final_output || streamingOutput
      : streamingOutput;

  useEffect(() => {
    if (isLive) {
      outputEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [shownOutput, shownReasoning, isLive]);

  const remainingMs =
    timing.nextRunAt && timing.nextRunAt > now ? timing.nextRunAt - now : 0;
  const intervalMinutes = Math.max(
    1,
    Math.round(
      settings.intervalMinutes || timing.intervalMs / 60000 || DEFAULT_SETTINGS.intervalMinutes
    )
  );

  let timingText = `Idle — send a message to start the ${intervalMinutes}-minute countdown.`;
  if (!settings.enabled) {
    timingText = 'Memory agent is off.';
  } else if (timing.running) {
    timingText = 'Building memory now…';
  } else if (timing.nextRunAt && remainingMs > 0) {
    timingText = `Next automatic memory build in ${fmtClock(remainingMs)}`;
  } else if (timing.nextRunAt && remainingMs <= 0) {
    timingText = 'Memory build is due…';
  }

  const handleBuildNow = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/memory-agent/run`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!data.ok) {
        setNotice(data.error || 'Could not start a memory build.');
        setTimeout(() => setNotice(null), 5000);
      }
    } catch (err: any) {
      setNotice(err?.message || 'Could not start a memory build.');
      setTimeout(() => setNotice(null), 5000);
    } finally {
      setBusy(false);
    }
  };

  const handleAbort = async () => {
    setBusy(true);
    try {
      await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/memory-agent/abort`, {
        method: 'POST',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStopTiming = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/memory-agent/stop-timing`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!data.ok) {
        setNotice(data.error || 'Could not stop the memory timer.');
        setTimeout(() => setNotice(null), 5000);
      } else if (data.timing) {
        setTiming(data.timing);
      }
    } catch (err: any) {
      setNotice(err?.message || 'Could not stop the memory timer.');
      setTimeout(() => setNotice(null), 5000);
    } finally {
      setBusy(false);
    }
  };

  if (!isOpen) return null;

  const filesUpdated = activeRun ? parseFilesUpdated(activeRun.files_updated) : [];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="summary-agent-modal" onClick={(e) => e.stopPropagation()}>
        <header className="summary-agent-head">
          <div className="summary-agent-head-left">
            <div className="summary-agent-title-icon">
              <Brain size={16} />
            </div>
            <div>
              <div className="summary-agent-title-row">
                <span>Memory Agent — Self-Evolution Monitor</span>
                <span className={`memory-state-badge ${settings.enabled ? 'is-on' : 'is-off'}`}>
                  {settings.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <div className="summary-agent-subtitle">
                Background agent that reads this chat's context after {intervalMinutes} minutes
                without a new message and curates .mythgram/memory so the main agent evolves
                automatically.
              </div>
            </div>
          </div>

          <div className="summary-agent-head-actions">
            {settings.enabled && timing.pending && (
              <button
                type="button"
                className="btn-secondary inline-center"
                disabled={busy}
                onClick={() => void handleStopTiming()}
                title="Cancel the pending automatic memory build"
              >
                <TimerOff size={12} />
                Stop timer
              </button>
            )}
            {isLive ? (
              <button
                type="button"
                className="btn-secondary inline-center"
                disabled={busy}
                onClick={() => void handleAbort()}
              >
                <Square size={12} />
                Abort
              </button>
            ) : (
              <button
                type="button"
                className="btn-secondary inline-center"
                disabled={busy || !settings.enabled}
                onClick={() => void handleBuildNow()}
                title="Run a memory build right now"
              >
                <Zap size={12} />
                Build now
              </button>
            )}
            {onOpenSettings && (
              <button
                type="button"
                className="btn-secondary inline-center"
                onClick={onOpenSettings}
                title="Open Settings → Memory"
              >
                <Settings size={12} />
                Settings
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>

        {!settings.enabled && (
          <div className="summary-action-notice">
            Memory agent is disabled. Turn it on in Settings → Memory to let it build memory
            automatically after {intervalMinutes} minutes without new input.
          </div>
        )}

        {notice && <div className="summary-action-notice">{notice}</div>}

        <div className="summary-state-bar">
          <div className="summary-state-info">
            <Clock size={13} />
            <span>{timingText}</span>
          </div>
          <div className="summary-state-info">
            {timing.running ? (
              <>
                <Loader2 size={13} className="spin" />
                <span>Live streaming memory build…</span>
              </>
            ) : (
              <>
                <Brain size={13} />
                <span>{runs.length} build{runs.length === 1 ? '' : 's'} recorded</span>
              </>
            )}
          </div>
        </div>

        <div className="summary-agent-body">
          <aside className="summary-runs-list">
            <div className="summary-runs-list-header">Memory Builds ({runs.length})</div>
            <div className="summary-runs-scroll">
              {loading && runs.length === 0 ? (
                <div className="summary-empty-runs">
                  <div className="spinner" />
                  <span>Loading memory agent runs…</span>
                </div>
              ) : runs.length === 0 ? (
                <div className="summary-empty-runs">
                  <Brain size={22} style={{ opacity: 0.35 }} />
                  <span>
                    No memory builds yet. Send a message and wait {intervalMinutes} minutes, or
                    press Build now.
                  </span>
                </div>
              ) : (
                runs.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className={`summary-run-item ${
                      selectedRunId === run.id ? 'is-selected' : ''
                    }`}
                    onClick={() => selectRun(run)}
                  >
                    <div className="summary-run-item-top">
                      <span className="summary-run-method-tag">
                        <Brain size={11} />
                        {run.trigger === 'timer' ? `Auto ${intervalMinutes}m` : 'Manual'}
                      </span>
                      <span className={`summary-run-status is-${run.status}`}>
                        {statusIcon(run.status)}
                        {run.status}
                      </span>
                    </div>
                    <div className="summary-run-agent-line">
                      {run.context_message_count} context messages
                    </div>
                    <div className="summary-run-metrics-line">
                      <span>{fmtDuration(run.started_at, run.completed_at)}</span>
                      <span>·</span>
                      <span>{parseFilesUpdated(run.files_updated).length} files</span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>

          <section className="summary-inspector">
            {!activeRun ? (
              <div className="summary-inspector-empty">
                <Brain size={26} style={{ opacity: 0.35 }} />
                <div style={{ fontSize: 14, fontWeight: 600, color: '#d4d4d4' }}>
                  No Memory Build Selected
                </div>
                <p style={{ maxWidth: 480, margin: 0, fontSize: 12.5, color: '#7d7d7d' }}>
                  After {intervalMinutes} minutes without a new message, the Memory Agent reads
                  this chat's context (system prompt excluded), updates the memory files, and
                  streams its reasoning, tool activity, and final report here.
                </p>
              </div>
            ) : (
              <div className="summary-inspector-scroll">
                <div className="summary-metrics-grid">
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Status</span>
                    <span className="summary-metric-val" style={{ fontSize: 12 }}>
                      {statusIcon(activeRun.status)} {activeRun.status}
                    </span>
                    <span className="summary-metric-sub">
                      {activeRun.trigger === 'timer'
                        ? `Automatic ${intervalMinutes}-minute build`
                        : 'Manual build'}
                    </span>
                  </div>
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Context Analyzed</span>
                    <span className="summary-metric-val">
                      {activeRun.context_message_count} msgs
                    </span>
                    <span className="summary-metric-sub">System prompt excluded</span>
                  </div>
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Memory Files Updated</span>
                    <span className="summary-metric-val">{filesUpdated.length}</span>
                    <span className="summary-metric-sub">
                      {filesUpdated.length > 0 ? filesUpdated.join(', ') : 'No files written yet'}
                    </span>
                  </div>
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Started</span>
                    <span className="summary-metric-val" style={{ fontSize: 11.5 }}>
                      {fmtTime(activeRun.started_at)}
                    </span>
                    <span className="summary-metric-sub">
                      Duration {fmtDuration(activeRun.started_at, activeRun.completed_at)}
                    </span>
                  </div>
                </div>

                {activeRun.error && (
                  <div className="summary-error-block">
                    <AlertCircle size={14} />
                    <span>{activeRun.error}</span>
                  </div>
                )}

                <div className="summary-block-card is-reasoning">
                  <button
                    type="button"
                    className="summary-block-header"
                    onClick={() => setReasoningExpanded(!reasoningExpanded)}
                  >
                    <div className="summary-block-header-left">
                      {reasoningExpanded ? (
                        <ChevronDown size={14} />
                      ) : (
                        <ChevronRight size={14} />
                      )}
                      <Brain size={14} color="#a1a1a1" />
                      <span>Memory Agent Reasoning &amp; Thinking</span>
                      <span className="summary-block-pill">Excluded from main context</span>
                    </div>
                    <div className="summary-block-header-right">
                      <Clock size={12} />
                      <span>{fmtDuration(activeRun.started_at, activeRun.completed_at)}</span>
                    </div>
                  </button>
                  {reasoningExpanded && (
                    <div className="summary-reasoning-body">
                      {shownReasoning ? (
                        <pre className="summary-reasoning-pre">{shownReasoning}</pre>
                      ) : isLive ? (
                        <span className="summary-muted-placeholder">
                          Waiting for reasoning tokens from the model…
                        </span>
                      ) : (
                        <span className="summary-muted-placeholder">
                          This build produced no separate reasoning tokens.
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="summary-block-card is-final-summary">
                  <div className="summary-block-header static">
                    <div className="summary-block-header-left">
                      <FileText size={14} color="#22c55e" />
                      <span>Memory Build Report</span>
                      {isLive && (
                        <span className="summary-streaming-pill">
                          <Loader2 size={11} className="spin" /> Live Streaming…
                        </span>
                      )}
                    </div>
                    <span className="summary-block-pill green">
                      {Math.ceil((shownOutput || '').length / 4)} tokens
                    </span>
                  </div>
                  <div className="summary-final-body">
                    {shownOutput ? (
                      <MarkdownRenderer content={shownOutput} />
                    ) : isLive ? (
                      <div className="thinking-row">
                        <div className="spinner" />
                        <span>Memory agent is analyzing the conversation…</span>
                      </div>
                    ) : (
                      <span className="summary-muted-placeholder">
                        No report text produced.
                      </span>
                    )}
                    <div ref={outputEndRef} />
                  </div>
                </div>

                <div className="summary-block-card">
                  <button
                    type="button"
                    className="summary-block-header"
                    onClick={() => setToolsExpanded(!toolsExpanded)}
                  >
                    <div className="summary-block-header-left">
                      {toolsExpanded ? (
                        <ChevronDown size={14} />
                      ) : (
                        <ChevronRight size={14} />
                      )}
                      <Wrench size={14} color="#a1a1a1" />
                      <span>Agent Activities</span>
                      <span className="summary-block-pill">
                        {detail?.activities.length || 0} tool calls
                      </span>
                    </div>
                  </button>
                  {toolsExpanded && (
                    <div className="memory-tool-list">
                      {(detail?.activities || []).length === 0 ? (
                        <span className="summary-muted-placeholder">
                          No tool activity recorded for this build.
                        </span>
                      ) : (
                        (detail?.activities || []).map((activity) => (
                          <div key={activity.id} className="memory-tool-item">
                            <div className="memory-tool-head">
                              <span className="memory-tool-name">{activity.tool_name}</span>
                              <span
                                className={`memory-tool-status ${
                                  activity.status === 'error' ? 'is-error' : ''
                                }`}
                              >
                                {activity.status}
                              </span>
                            </div>
                            <pre className="memory-tool-args">
                              {activity.args_json}
                            </pre>
                            {activity.result_json && (
                              <pre className="memory-tool-result">
                                {activity.result_json.length > 600
                                  ? `${activity.result_json.slice(0, 600)}…`
                                  : activity.result_json}
                              </pre>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
