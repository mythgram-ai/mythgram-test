import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Menu,
  Settings,
  Send,
  Square,
  ArrowLeft,
  Users,
  Crown,
  UserRound,
  Radio,
  MessageSquare,
  ChevronRight,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import {
  DEFAULT_MULTI_AGENT_LOGO,
  abortMultiAgentAgent,
  fetchMultiAgentTeam,
  sendMultiAgentMessage,
  type AgentStatus,
  type MultiAgentTeamView,
} from '../lib/multiAgentApi';

interface MultiAgentChatPageProps {
  teamId: string;
  initialAgentId?: string;
  onOpenSidebar: () => void;
  onOpenSettings: () => void;
  onBackToTeams: () => void;
}

interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  name?: string;
  content: string;
  reasoning?: string;
  created_at: number;
}

type AgentView = MultiAgentTeamView['agents'][number];

const STATUS_LABEL: Record<AgentStatus['status'], string> = {
  working: 'Working',
  idle: 'Idle',
  waiting: 'Waiting',
  completed: 'Completed',
  failed: 'Failed',
  aborted: 'Stopped',
  unknown: 'Unknown',
};

const statusClass = (s: string) => {
  if (s === 'working' || s === 'running') return 'is-working';
  if (s === 'failed' || s === 'error') return 'is-error';
  if (s === 'completed') return 'is-done';
  if (s === 'waiting') return 'is-waiting';
  return 'is-idle';
};

function fmtTime(ts: number) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

const ConversationBubble: React.FC<{ conv: MultiAgentTeamView['conversations'][number] }> = ({
  conv,
}) => {
  const isTask = conv.kind === 'task';
  const isReport = conv.kind === 'report';
  const label = isTask ? 'Task' : isReport ? 'Report' : conv.kind === 'peer' ? 'Peer' : 'Message';
  return (
    <div className="ma-sys-row">
      <div className={`ma-sys-bubble kind-${conv.kind}`}>
        <div className="ma-sys-head">
          <span className="ma-sys-from">{conv.from_agent_name}</span>
          <ChevronRight size={11} />
          <span className="ma-sys-to">{conv.to_agent_name}</span>
          <span className={`ma-sys-kind kind-${conv.kind}`}>{label}</span>
        </div>
        <div className="ma-sys-content">{conv.content}</div>
      </div>
    </div>
  );
};

export const MultiAgentChatPage: React.FC<MultiAgentChatPageProps> = ({
  teamId,
  initialAgentId,
  onOpenSidebar,
  onOpenSettings,
  onBackToTeams,
}) => {
  const [view, setView] = useState<MultiAgentTeamView | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(initialAgentId || '');
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [running, setRunning] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [loadingReplay, setLoadingReplay] = useState(true);
  const [leftOpen, setLeftOpen] = useState(true);
  const [showTeamFeed, setShowTeamFeed] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const scrollToBottom = () =>
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });

  const selectedAgent: AgentView | null =
    view?.agents.find((a) => a.agent_id === selectedAgentId) || view?.leader || null;

  // Default to the leader once the view loads.
  useEffect(() => {
    if (!selectedAgentId && view) setSelectedAgentId(view.leader.agent_id);
  }, [view, selectedAgentId]);

  // Load team view (roster, statuses, conversations).
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const v = await fetchMultiAgentTeam(teamId);
      if (!cancelled && v) setView(v);
    };
    load();
    const interval = window.setInterval(load, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [teamId]);

  // Subscribe to the selected agent's live thread stream.
  useEffect(() => {
    if (!selectedAgent) return;
    let cancelled = false;
    let es: EventSource | null = null;
    let reconnect: number | undefined;
    setLoadingReplay(true);
    setMessages([]);

    const connect = () => {
      if (cancelled) return;
      es = new EventSource(
        `/api/multi-agent/teams/${encodeURIComponent(teamId)}/agents/${encodeURIComponent(
          selectedAgent.agent_id
        )}/stream`
      );

      es.addEventListener('replay_snapshot', (e: MessageEvent) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(e.data);
          setRunning(Boolean(data.thread?.isRunning));
          setMessages(
            (data.messages || [])
              .filter((m: any) => m.role !== 'system')
              .map((m: any) => ({
                id: m.id,
                role: m.role,
                name: m.name,
                content: m.content || '',
                reasoning: m.reasoning || '',
                created_at: m.created_at,
              }))
          );
        } finally {
          setLoadingReplay(false);
        }
      });

      es.addEventListener('session_status', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        setRunning(evt.payload?.status === 'running');
      });

      es.addEventListener('assistant_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        setRunning(true);
        const id = evt.payload.messageId;
        setMessages((prev) =>
          prev.some((m) => m.id === id)
            ? prev
            : [
                ...prev,
                { id, role: 'assistant', content: '', reasoning: '', created_at: evt.timestamp || Date.now() },
              ]
        );
      });

      es.addEventListener('assistant_reasoning', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { messageId, delta } = evt.payload;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, reasoning: (m.reasoning || '') + delta } : m))
        );
      });

      es.addEventListener('assistant_delta', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { messageId, delta } = evt.payload;
        setMessages((prev) => {
          if (!prev.some((m) => m.id === messageId)) {
            return [
              ...prev,
              { id: messageId, role: 'assistant', content: delta, reasoning: '', created_at: Date.now() },
            ];
          }
          return prev.map((m) =>
            m.id === messageId ? { ...m, content: (m.content || '') + delta } : m
          );
        });
      });

      es.addEventListener('assistant_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { messageId, content, reasoning } = evt.payload;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? { ...m, content: content ?? m.content, reasoning: reasoning ?? m.reasoning }
              : m
          )
        );
      });

      es.addEventListener('tool_call_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { activityId, toolName, args } = evt.payload;
        setMessages((prev) =>
          prev.some((m) => m.id === `tool_${activityId}`)
            ? prev
            : [
                ...prev,
                {
                  id: `tool_${activityId}`,
                  role: 'tool',
                  name: toolName,
                  content: `Running ${toolName}…`,
                  created_at: evt.timestamp || Date.now(),
                },
              ]
        );
      });

      es.addEventListener('tool_call_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { activityId, toolName, status } = evt.payload;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === `tool_${activityId}`
              ? {
                  ...m,
                  content: `${toolName} ${status === 'error' ? 'failed' : 'completed'}.`,
                }
              : m
          )
        );
      });

      es.addEventListener('error', (e) => {
        const data = (e as MessageEvent).data;
        if (!data) return;
        let msg = 'Agent stopped with an error.';
        try {
          msg = JSON.parse(data).payload?.message || msg;
        } catch {
          /* noop */
        }
        setRunning(false);
        setMessages((prev) => [
          ...prev,
          { id: `err_${Date.now()}`, role: 'assistant', content: `⚠️ ${msg}`, created_at: Date.now() },
        ]);
      });

      es.onerror = () => {
        es?.close();
        if (!cancelled) reconnect = window.setTimeout(connect, 2000);
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnect) window.clearTimeout(reconnect);
      es?.close();
    };
  }, [teamId, selectedAgent?.agent_id]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, running]);

  const handleSend = async () => {
    const text = prompt.trim();
    if (!text || !selectedAgent) return;
    setPrompt('');
    setRunning(true);
    setMessages((prev) => [
      ...prev,
      { id: `local_${Date.now()}`, role: 'user', content: text, created_at: Date.now() },
    ]);
    await sendMultiAgentMessage(teamId, selectedAgent.agent_id, text);
  };

  const handleAbort = async () => {
    if (!selectedAgent) return;
    await abortMultiAgentAgent(teamId, selectedAgent.agent_id);
    setRunning(false);
  };

  // Only show the human-facing turns (user + assistant text), hide raw tool chatter by default.
  const visibleMessages = useMemo(
    () => messages.filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'tool'),
    [messages]
  );

  if (!view) {
    return (
      <main className="main-canvas">
        <div className="ma-chat-loading">
          <Loader2 size={20} className="spin" />
          <span>Loading team…</span>
        </div>
      </main>
    );
  }

  return (
    <main className="main-canvas ma-chat-canvas">
      <header className="main-topbar">
        <div className="topbar-left">
          <button type="button" className="icon-btn mobile-menu-btn" onClick={onOpenSidebar}>
            <Menu size={18} />
          </button>
          <button
            type="button"
            className="icon-btn ma-chat-back"
            onClick={onBackToTeams}
            title="Back to teams"
          >
            <ArrowLeft size={16} />
          </button>
          <div className="app-topbar-brand">
            <Users size={15} />
            <span>{view.team.name}</span>
            <span className="version-block">{view.members.length + 1} agents</span>
          </div>
        </div>
        <div className="topbar-right">
          <button
            type="button"
            className={`topbar-btn ${showTeamFeed ? 'is-active' : ''}`}
            onClick={() => setShowTeamFeed((v) => !v)}
            title="Toggle team activity feed"
          >
            <Radio size={13} />
            <span>Team Feed</span>
          </button>
          <button
            type="button"
            className="icon-btn ma-chat-left-toggle"
            onClick={() => setLeftOpen((v) => !v)}
            title="Toggle agent list"
          >
            <MessageSquare size={16} />
          </button>
          <button type="button" className="topbar-btn" onClick={onOpenSettings}>
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <div className="ma-chat-layout">
        {/* Left: agent cards */}
        {leftOpen && (
          <aside className="ma-agent-rail">
            <div className="ma-agent-rail-label">
              <Crown size={12} /> Leader
            </div>
            <AgentRailCard
              agent={view.leader}
              active={selectedAgent?.agent_id === view.leader.agent_id}
              onClick={() => setSelectedAgentId(view.leader.agent_id)}
            />
            <div className="ma-agent-rail-label">
              <UserRound size={12} /> Members ({view.members.length})
            </div>
            {view.members.map((m) => (
              <AgentRailCard
                key={m.agent_id}
                agent={m}
                active={selectedAgent?.agent_id === m.agent_id}
                onClick={() => setSelectedAgentId(m.agent_id)}
              />
            ))}
          </aside>
        )}

        {/* Center: chat */}
        <section className="ma-chat-main">
          {selectedAgent && (
            <div className="ma-chat-header">
              <img
                className="ma-chat-avatar"
                src={selectedAgent.logo}
                alt=""
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                }}
              />
              <div className="ma-chat-header-text">
                <div className="ma-chat-header-name">
                  {selectedAgent.name}
                  <span className={`ma-status-chip ${statusClass(selectedAgent.status.status)}`}>
                    {STATUS_LABEL[selectedAgent.status.status]}
                  </span>
                </div>
                <div className="ma-chat-header-sub">
                  {selectedAgent.role === 'leader' ? 'Team Leader' : 'Team Member'}
                  {selectedAgent.description ? ` · ${selectedAgent.description}` : ''}
                  {selectedAgent.status.queued_messages > 0 &&
                    ` · ${selectedAgent.status.queued_messages} queued`}
                </div>
              </div>
            </div>
          )}

          <div className="ma-chat-scroll">
            <div className="ma-chat-messages">
              {loadingReplay && (
                <div className="thinking-row">
                  <div className="spinner" />
                  <span>Loading conversation…</span>
                </div>
              )}

              {!loadingReplay && visibleMessages.length === 0 && (
                <div className="ma-chat-empty">
                  <ShieldCheck size={30} strokeWidth={1.3} />
                  <p>
                    {selectedAgent?.role === 'leader'
                      ? 'Give the team leader an objective. It will delegate work to its members and coordinate results.'
                      : `Send a direct message to ${selectedAgent?.name}.`}
                  </p>
                </div>
              )}

              {visibleMessages.map((m) => {
                if (m.role === 'user') {
                  const incoming =
                    m.content.startsWith('[Task from') ||
                    m.content.startsWith('[Report from') ||
                    m.content.startsWith('[Message from') ||
                    m.content.startsWith('### Queued messages');
                  return (
                    <div
                      key={m.id}
                      className={`ma-bubble-row ${incoming ? 'is-incoming' : 'is-user'}`}
                    >
                      <div className={`ma-bubble ${incoming ? 'is-incoming' : 'is-user'}`}>
                        {incoming ? (
                          <div className="ma-bubble-markdown">
                            <MarkdownRenderer content={m.content} />
                          </div>
                        ) : (
                          m.content
                        )}
                        <span className="ma-bubble-time">{fmtTime(m.created_at)}</span>
                      </div>
                    </div>
                  );
                }
                if (m.role === 'tool') {
                  return (
                    <div key={m.id} className="ma-tool-chip">
                      <Radio size={10} />
                      <span>{m.content}</span>
                    </div>
                  );
                }
                return (
                  <div key={m.id} className="ma-bubble-row is-agent">
                    <div className="ma-bubble is-agent">
                      {m.reasoning && <div className="reasoning-inline">{m.reasoning}</div>}
                      {m.content ? (
                        <div className="ma-bubble-markdown">
                          <MarkdownRenderer content={m.content} />
                        </div>
                      ) : running ? (
                        <span className="ma-typing">
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : null}
                      <span className="ma-bubble-time">{fmtTime(m.created_at)}</span>
                    </div>
                  </div>
                );
              })}

              {running && (
                <div className="thinking-row">
                  <div className="spinner" />
                  <span>{selectedAgent?.name} is working…</span>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>

          <div className="ma-chat-composer">
            <div className="ma-composer-inner">
              <textarea
                className="ma-composer-input"
                rows={1}
                placeholder={`Message ${selectedAgent?.name || 'agent'}…`}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
              />
              {running ? (
                <button type="button" className="ma-send-btn is-stop" onClick={handleAbort} title="Stop">
                  <Square size={13} fill="currentColor" />
                </button>
              ) : (
                <button
                  type="button"
                  className="ma-send-btn"
                  onClick={handleSend}
                  disabled={!prompt.trim()}
                  title="Send"
                >
                  <Send size={14} />
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Right: team activity feed */}
        {showTeamFeed && (
          <aside className="ma-feed-panel">
            <div className="ma-feed-head">
              <Radio size={13} />
              <span>Team Activity</span>
            </div>
            <div className="ma-feed-body">
              {view.conversations.length === 0 && (
                <div className="ma-empty">No agent-to-agent messages yet.</div>
              )}
              {[...view.conversations].reverse().map((c) => (
                <ConversationBubble key={c.id} conv={c} />
              ))}
            </div>
          </aside>
        )}
      </div>
    </main>
  );
};

const AgentRailCard: React.FC<{
  agent: AgentView;
  active: boolean;
  onClick: () => void;
}> = ({ agent, active, onClick }) => {
  return (
    <button
      type="button"
      className={`ma-rail-card ${active ? 'is-active' : ''}`}
      onClick={onClick}
    >
      <span className="ma-rail-avatar-wrap">
        <img
          className="ma-rail-avatar"
          src={agent.logo}
          alt=""
          onError={(e) => {
            (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
          }}
        />
        <span className={`ma-status-dot ${statusClass(agent.status.status)}`} />
      </span>
      <span className="ma-rail-body">
        <span className="ma-rail-name">{agent.name}</span>
        <span className="ma-rail-sub">
          {agent.role === 'leader' ? 'Leader' : 'Member'}
          {agent.status.queued_messages > 0 ? ` · ${agent.status.queued_messages} queued` : ''}
        </span>
        <span className="ma-rail-desc">{agent.description}</span>
      </span>
    </button>
  );
};