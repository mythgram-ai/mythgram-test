import React, { useEffect, useState, useRef } from 'react';
import {
  X,
  Minimize2,
  Scissors,
  Sparkles,
  Brain,
  FileText,
  Play,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  PauseCircle,
  Bot,
  ShieldCheck,
  Clock,
  ChevronDown,
  ChevronRight,
  Settings,
} from 'lucide-react';
import { MarkdownRenderer } from './MarkdownRenderer';

export interface ContextRunItem {
  id: string;
  sessionId: string;
  targetId: string;
  scope: 'main' | 'sub_agent' | 'multi_agent';
  agentName: string;
  method: 'compact' | 'sliding';
  status: 'running' | 'completed' | 'error' | 'aborted';
  providerId: string;
  modelId: string;
  contextWindow: number;
  triggerPercent: number;
  tokensBefore: number;
  tokensAfter: number;
  removedTokens: number;
  messagesBefore: number;
  messagesAfter: number;
  removedMessagesCount: number;
  preservedInfo: {
    systemPromptProtected: boolean;
    latestUserInputProtected: boolean;
    memoryProtected: boolean;
    knowledgeProtected: boolean;
    protectedMessageCount: number;
  };
  reasoning: string;
  summary: string;
  error?: string;
  startedAt: number;
  completedAt?: number;
}

export interface PausedAgentInfo {
  targetId: string;
  sessionId: string;
  scope: 'main' | 'sub_agent' | 'multi_agent';
  agentName: string;
  method: 'compact' | 'sliding';
  runId: string;
  pausedAt: number;
}

export interface SessionContextStateView {
  targetId: string;
  sessionId: string;
  mode: 'compact' | 'sliding' | 'off';
  excludedMessageIds: string[];
  compactedSummary?: {
    runId: string;
    summary: string;
    tokens: number;
    createdAt: number;
  } | null;
  updatedAt: number;
}

interface SummaryAgentModalProps {
  sessionId: string;
  targetId?: string;
  isOpen: boolean;
  onClose: () => void;
  onOpenContextSettings?: () => void;
}

function fmtTokens(n: number): string {
  if (!n || n <= 0) return '0';
  return Math.round(n).toLocaleString('en-US');
}

function fmtDuration(start: number, end?: number): string {
  const ms = Math.max(0, (end || Date.now()) - start);
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export const SummaryAgentModal: React.FC<SummaryAgentModalProps> = ({
  sessionId,
  targetId,
  isOpen,
  onClose,
  onOpenContextSettings,
}) => {
  const [runs, setRuns] = useState<ContextRunItem[]>([]);
  const [pausedAgents, setPausedAgents] = useState<PausedAgentInfo[]>([]);
  const [contextState, setContextState] = useState<SessionContextStateView | null>(null);
  const [activeMode, setActiveMode] = useState<string>('compact');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [reasoningExpanded, setReasoningExpanded] = useState<boolean>(true);
  const [triggering, setTriggering] = useState<'compact' | 'sliding' | null>(null);
  const [resetting, setResetting] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const summaryScrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  // Connect to dedicated live SSE stream `/api/sessions/:id/context/stream`
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: any = null;
    const targetQuery = targetId
      ? `?targetId=${encodeURIComponent(targetId)}`
      : '';
    const targetFetchQuery = targetId
      ? `&targetId=${encodeURIComponent(targetId)}`
      : '';

    setRuns([]);
    setPausedAgents([]);
    setContextState(null);
    setSelectedRunId(null);

    const connect = () => {
      if (cancelled) return;
      es = new EventSource(
        `/api/sessions/${encodeURIComponent(sessionId)}/context/stream${targetQuery}`
      );

      es.addEventListener('context_snapshot', (e: MessageEvent) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(e.data);
          if (Array.isArray(data.runs)) {
            setRuns(data.runs);
            if (!selectedRunId && data.runs.length > 0) {
              setSelectedRunId(data.runs[0].id);
            }
          }
          if (Array.isArray(data.paused)) {
            setPausedAgents(data.paused);
          }
          if (data.state) {
            setContextState(data.state);
          }
          if (data.settings?.mode) {
            setActiveMode(data.settings.mode);
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('context_agent_paused', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload as PausedAgentInfo;
        setPausedAgents((prev) => {
          const filtered = prev.filter((item) => item.targetId !== p.targetId);
          return [...filtered, p];
        });
      });

      es.addEventListener('context_agent_resumed', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const targetId = evt.targetId || evt.payload?.targetId;
        setPausedAgents((prev) => prev.filter((item) => item.targetId !== targetId));
      });

      es.addEventListener('context_run_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const run = evt.payload as ContextRunItem;
        setRuns((prev) => {
          const rest = prev.filter((r) => r.id !== run.id);
          return [run, ...rest];
        });
        setSelectedRunId(run.id);
      });

      es.addEventListener('context_run_reasoning_delta', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { runId, fullReasoning, delta } = evt.payload || {};
        setRuns((prev) =>
          prev.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  reasoning: fullReasoning ?? (r.reasoning || '') + (delta || ''),
                }
              : r
          )
        );
      });

      es.addEventListener('context_run_summary_delta', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { runId, fullSummary, delta } = evt.payload || {};
        setRuns((prev) =>
          prev.map((r) =>
            r.id === runId
              ? {
                  ...r,
                  summary: fullSummary ?? (r.summary || '') + (delta || ''),
                }
              : r
          )
        );
      });

      es.addEventListener('context_run_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const run = evt.payload as ContextRunItem;
        setRuns((prev) => {
          const exists = prev.some((r) => r.id === run.id);
          if (!exists) return [run, ...prev];
          return prev.map((r) => (r.id === run.id ? run : r));
        });
        // Refresh session context state snapshot
        fetch(
          `/api/context/runs?sessionId=${encodeURIComponent(
            sessionId
          )}${targetFetchQuery}`
        )
          .then((res) => res.json())
          .then((d) => {
            if (d?.state) setContextState(d.state);
          })
          .catch(() => {});
      });

      es.addEventListener('context_run_error', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const run = evt.payload as ContextRunItem;
        setRuns((prev) => prev.map((r) => (r.id === run.id ? run : r)));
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
  }, [isOpen, sessionId, targetId]);

  const activeRun =
    runs.find((r) => r.id === selectedRunId) || runs[0] || null;

  useEffect(() => {
    if (activeRun?.status === 'running') {
      summaryScrollRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeRun?.summary, activeRun?.reasoning, activeRun?.status]);

  if (!isOpen) return null;

  const handleManualTrigger = async (method: 'compact' | 'sliding') => {
    setTriggering(method);
    setActionNotice(
      method === 'compact'
        ? 'Running Context Compaction Summary Agent…'
        : 'Running Sliding Window Pruning…'
    );
    try {
      const targetQuery = targetId
        ? `?targetId=${encodeURIComponent(targetId)}`
        : '';
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/context/trigger${targetQuery}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ method }),
        }
      );
      const data = await res.json();
      if (!data.ok) {
        setActionNotice(data.error || 'Failed to run context operation.');
      } else if (!data.triggered) {
        setActionNotice(
          'Not enough prior conversation messages to compact yet (latest user input and system prompt are protected).'
        );
      } else {
        if (data.runRecord?.id) setSelectedRunId(data.runRecord.id);
        if (data.state) setContextState(data.state);
        setActionNotice(
          method === 'compact'
            ? 'Compaction complete — active context replaced with summary!'
            : 'Sliding window pruning complete!'
        );
      }
    } catch (err: any) {
      setActionNotice(err?.message || 'Context operation failed.');
    } finally {
      setTriggering(null);
      setTimeout(() => setActionNotice(null), 5000);
    }
  };

  const handleResetContextState = async () => {
    setResetting(true);
    try {
      const targetQuery = targetId
        ? `?targetId=${encodeURIComponent(targetId)}`
        : '';
      const res = await fetch(
        `/api/sessions/${encodeURIComponent(sessionId)}/context/reset${targetQuery}`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (data?.ok) {
        setContextState(data.state || null);
        setActionNotice('Cleared active compacted state — full session messages restored to LLM.');
        setTimeout(() => setActionNotice(null), 4000);
      }
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="summary-agent-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <header className="summary-agent-head">
          <div className="summary-agent-head-left">
            <div className="summary-agent-title-icon">
              <Sparkles size={16} />
            </div>
            <div>
              <div className="summary-agent-title-row">
                <span>Context Summary Agent &amp; Engine Monitor</span>
                <span className="topbar-badge">
                  Mode: {activeMode === 'compact' ? 'Compaction (90%)' : activeMode === 'sliding' ? 'Sliding Window (99%)' : 'Manual'}
                </span>
              </div>
              <div className="summary-agent-subtitle">
                Live streaming inspector for Compaction Summary Agent runs, separate reasoning vs. pure summary blocks, and sliding window pruning (Main + Sub-Agents)
              </div>
            </div>
          </div>

          <div className="summary-agent-head-actions">
            <button
              type="button"
              className="btn-secondary inline-center"
              disabled={triggering !== null}
              onClick={() => void handleManualTrigger('compact')}
              title="Run Context Compaction Summary Agent right now on this session"
            >
              {triggering === 'compact' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Play size={13} />
              )}
              <span>Compact Now</span>
            </button>

            <button
              type="button"
              className="btn-secondary inline-center"
              disabled={triggering !== null}
              onClick={() => void handleManualTrigger('sliding')}
              title="Run Sliding Window 30% pruning right now on this session"
            >
              {triggering === 'sliding' ? (
                <Loader2 size={13} className="spin" />
              ) : (
                <Scissors size={13} />
              )}
              <span>Slide 30% Now</span>
            </button>

            {onOpenContextSettings && (
              <button
                type="button"
                className="btn-secondary inline-center"
                onClick={() => {
                  onClose();
                  onOpenContextSettings();
                }}
                title="Open Context Settings"
              >
                <Settings size={13} />
                <span>Settings</span>
              </button>
            )}

            <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Live Paused Banner when Main Agent or Sub-Agent is paused for Context Compaction / Sliding */}
        {pausedAgents.length > 0 && (
          <div className="summary-paused-banner">
            <PauseCircle size={15} className="spin" />
            <div>
              <strong>
                {pausedAgents.map((p) => p.agentName).join(', ')} paused for{' '}
                {pausedAgents[0].method === 'compact'
                  ? 'Context Compaction Summary Generation'
                  : 'Sliding Window Context Pruning'}
                …
              </strong>
              <span>
                Agent execution will automatically resume the instant this context pass completes.
              </span>
            </div>
          </div>
        )}

        {actionNotice && <div className="summary-action-notice">{actionNotice}</div>}

        {/* Active Session Context State Bar */}
        {contextState &&
          (Boolean(contextState.compactedSummary?.summary) ||
            (contextState.excludedMessageIds?.length || 0) > 0) && (
            <div className="summary-state-bar">
              <div className="summary-state-info">
                <ShieldCheck size={14} color="#22c55e" />
                <span>
                  Active Session State:{' '}
                  <strong>{contextState.excludedMessageIds?.length || 0}</strong> historical
                  messages compacted/pruned from LLM context
                  {contextState.compactedSummary
                    ? ` · Active Summary: ${fmtTokens(contextState.compactedSummary.tokens)} tokens`
                    : ''}
                </span>
              </div>
              <button
                type="button"
                className="btn-secondary inline-center"
                style={{ padding: '4px 9px', fontSize: 11.5 }}
                onClick={handleResetContextState}
                disabled={resetting}
              >
                <RotateCcw size={11} />
                <span>Restore Uncompacted History</span>
              </button>
            </div>
          )}

        {/* Split Body: Left Run List + Right Live Stream Inspector */}
        <div className="summary-agent-body">
          {/* Left Sidebar: Runs History */}
          <aside className="summary-runs-list">
            <div className="summary-runs-list-header">
              <span>Summary &amp; Context Runs ({runs.length})</span>
            </div>
            <div className="summary-runs-scroll">
              {runs.length === 0 ? (
                <div className="summary-empty-runs">
                  <Minimize2 size={20} style={{ opacity: 0.45 }} />
                  <div>No automatic or manual context runs in this session yet.</div>
                  <div style={{ fontSize: 11, color: '#6e6e6e' }}>
                    Runs trigger automatically at 90% (Compaction) or 99% (Sliding Window), or click{' '}
                    <strong>Compact Now</strong> above to test live streaming.
                  </div>
                </div>
              ) : (
                runs.map((run) => {
                  const isSelected = activeRun?.id === run.id;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className={`summary-run-item ${isSelected ? 'is-selected' : ''}`}
                      onClick={() => setSelectedRunId(run.id)}
                    >
                      <div className="summary-run-item-top">
                        <span className="summary-run-method-tag">
                          {run.method === 'compact' ? (
                            <>
                              <Minimize2 size={11} /> Compaction
                            </>
                          ) : (
                            <>
                              <Scissors size={11} /> Sliding
                            </>
                          )}
                        </span>
                        <span className={`summary-run-status is-${run.status}`}>
                          {run.status === 'running' && <Loader2 size={11} className="spin" />}
                          {run.status === 'completed' && <CheckCircle2 size={11} />}
                          {run.status === 'error' && <AlertCircle size={11} />}
                          {run.status}
                        </span>
                      </div>

                      <div className="summary-run-agent-line">
                        {run.scope === 'sub_agent' ? <Bot size={11} /> : <Sparkles size={11} />}
                        <span>{run.agentName}</span>
                      </div>

                      <div className="summary-run-metrics-line">
                        <span>
                          {fmtTokens(run.tokensBefore)} → {fmtTokens(run.tokensAfter)} tok
                        </span>
                        <span>·</span>
                        <span>{fmtDuration(run.startedAt, run.completedAt)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Inspector: Metadata + Separate Reasoning Block + Pure Final Summary Stream */}
          <section className="summary-inspector">
            {!activeRun ? (
              <div className="summary-inspector-empty">
                <Sparkles size={26} style={{ opacity: 0.35 }} />
                <div style={{ fontSize: 14, fontWeight: 600, color: '#d4d4d4' }}>
                  No Summary Agent Run Selected
                </div>
                <p style={{ maxWidth: 460, margin: 0, fontSize: 12.5, color: '#7d7d7d' }}>
                  When your chat or any sub-agent hits the configured context threshold (90% for
                  Compaction, 99% for Sliding Window), the main agent pauses here while the Summary
                  Agent streams its reasoning and final continuation summary in real time.
                </p>
              </div>
            ) : (
              <div className="summary-inspector-scroll">
                {/* Run Metrics Strip */}
                <div className="summary-metrics-grid">
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Tokens Before → After</span>
                    <span className="summary-metric-val">
                      {fmtTokens(activeRun.tokensBefore)} → {fmtTokens(activeRun.tokensAfter)}
                    </span>
                    <span className="summary-metric-sub">
                      Saved {fmtTokens(activeRun.removedTokens)} tokens
                    </span>
                  </div>
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Messages Handled</span>
                    <span className="summary-metric-val">
                      {activeRun.removedMessagesCount} compacted
                    </span>
                    <span className="summary-metric-sub">
                      {activeRun.messagesBefore} → {activeRun.messagesAfter} active msgs
                    </span>
                  </div>
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Model &amp; Provider</span>
                    <span className="summary-metric-val" style={{ fontSize: 12 }}>
                      {activeRun.modelId}
                    </span>
                    <span className="summary-metric-sub">
                      {activeRun.providerId} · Window {fmtTokens(activeRun.contextWindow)}
                    </span>
                  </div>
                  <div className="summary-metric-box">
                    <span className="summary-metric-label">Protected Untouched</span>
                    <span className="summary-metric-val" style={{ fontSize: 12 }}>
                      SysPrompt + Latest Input
                    </span>
                    <span className="summary-metric-sub">
                      {activeRun.method === 'sliding'
                        ? 'Memory + Knowledge preserved'
                        : 'No summary token cap'}
                    </span>
                  </div>
                </div>

                {activeRun.error && (
                  <div className="summary-error-block">
                    <AlertCircle size={14} />
                    <span>{activeRun.error}</span>
                  </div>
                )}

                {/* BLOCK 1: Separate Reasoning & Thinking Block */}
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
                      <span>Summary Agent Reasoning &amp; Thinking Block</span>
                      <span className="summary-block-pill">Excluded from Main Agent Context</span>
                    </div>
                    <div className="summary-block-header-right">
                      <Clock size={12} />
                      <span>{fmtDuration(activeRun.startedAt, activeRun.completedAt)}</span>
                    </div>
                  </button>

                  {reasoningExpanded && (
                    <div className="summary-reasoning-body">
                      {activeRun.reasoning ? (
                        <pre className="summary-reasoning-pre">{activeRun.reasoning}</pre>
                      ) : activeRun.status === 'running' ? (
                        <span className="summary-muted-placeholder">
                          Waiting for reasoning tokens from model (if model emits thinking tokens, they appear strictly in this block)…
                        </span>
                      ) : (
                        <span className="summary-muted-placeholder">
                          Model produced direct summary output with no separate reasoning tokens.
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* BLOCK 2: Pure Final Summary Output Block */}
                <div className="summary-block-card is-final-summary">
                  <div className="summary-block-header static">
                    <div className="summary-block-header-left">
                      <FileText size={14} color="#22c55e" />
                      <span>
                        {activeRun.method === 'compact'
                          ? 'Final Pure Summary Output (Replaces Agent Context)'
                          : 'Sliding Window Execution Summary'}
                      </span>
                      {activeRun.status === 'running' && (
                        <span className="summary-streaming-pill">
                          <Loader2 size={11} className="spin" /> Live Streaming…
                        </span>
                      )}
                    </div>
                    <span className="summary-block-pill green">
                      {fmtTokens(Math.ceil((activeRun.summary || '').length / 4))} tokens
                    </span>
                  </div>

                  <div className="summary-final-body">
                    {activeRun.summary ? (
                      <MarkdownRenderer content={activeRun.summary} />
                    ) : activeRun.status === 'running' ? (
                      <div className="thinking-row">
                        <div className="spinner" />
                        <span>Summary agent is generating pure continuation summary…</span>
                      </div>
                    ) : (
                      <span className="summary-muted-placeholder">No summary text produced.</span>
                    )}
                    <div ref={summaryScrollRef} />
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
