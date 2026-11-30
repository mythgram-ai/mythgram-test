import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Send,
  Square,
  Loader2,
  Users,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { MarkdownRenderer } from '../../components/MarkdownRenderer';
import { ToolInlineCall } from '../../components/ToolInlineCall';
import type { ToolActivityItem } from '../../components/ToolInlineCall';
import { AgentLogo, AgentStatusDot } from './AgentLogo';
import {
  statusLabel,
  type AgentActivity,
  type MultiAgentMessage,
  type Team,
  type TeamAgent,
} from './types';

interface AgentRuntimeState {
  messages: MultiAgentMessage[];
  activities: AgentActivity[];
  status: TeamAgent['status'];
  streamingIds: Set<string>;
}

interface TeamChatViewProps {
  team: Team;
  onBack: () => void;
}

function newAgentState(status: TeamAgent['status']): AgentRuntimeState {
  return { messages: [], activities: [], status, streamingIds: new Set() };
}

function toToolActivity(a: AgentActivity): ToolActivityItem {
  return {
    id: a.id,
    session_id: a.session_id,
    tool_call_id: a.tool_call_id,
    tool_name: a.tool_name,
    args_json: a.args_json,
    result_json: a.result_json,
    status: a.status,
    created_at: a.created_at,
  };
}

/**
 * Live multi-agent team chat.
 *
 * Layout: a persistent left sidebar shows the Team Leader at the top and every team member
 * below in individual cards (status dot, logo, name). Clicking one shows THAT agent's
 * live-streaming conversation in the main column. You can send an input to the selected
 * individual agent, or — when the leader card is selected — interact with the whole team
 * through the leader (which delegates to members).
 */
export const TeamChatView: React.FC<TeamChatViewProps> = ({ team, onBack }) => {
  const agents = useMemo(
    () => [team.leader, ...team.members].filter(Boolean) as TeamAgent[],
    [team]
  );

  const [selectedId, setSelectedId] = useState<string>(team.leader?.id || agents[0]?.id || '');
  const [stateByAgent, setStateByAgent] = useState<Record<string, AgentRuntimeState>>(() => {
    const init: Record<string, AgentRuntimeState> = {};
    for (const a of agents) init[a.id] = newAgentState(a.status);
    return init;
  });
  const [loading, setLoading] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sendError, setSendError] = useState('');

  const selectedAgent = agents.find((a) => a.id === selectedId) || agents[0] || null;
  const selectedState = selectedAgent ? stateByAgent[selectedAgent.id] : undefined;
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const runningAny = agents.some(
    (a) => (stateByAgent[a.id]?.status || 'idle') === 'working'
  );

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  useEffect(() => {
    scrollToBottom();
  }, [selectedState?.messages, selectedState?.activities, scrollToBottom]);

  const updateAgent = useCallback(
    (agentId: string, updater: (prev: AgentRuntimeState) => AgentRuntimeState) => {
      setStateByAgent((prev) => {
        const current = prev[agentId] || newAgentState('idle');
        return { ...prev, [agentId]: updater(current) };
      });
    },
    []
  );

  // Subscribe to the team SSE stream; route each event to the matching agent card.
  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    let reconnect: any = null;

    const connect = () => {
      if (cancelled) return;
      es = new EventSource(`/api/multi-agent/teams/${team.id}/stream`);

      es.addEventListener('replay_snapshot', (e: MessageEvent) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(e.data);
          const next: Record<string, AgentRuntimeState> = {};
          for (const snap of data.agents || []) {
            next[snap.agentId] = {
              messages: snap.messages || [],
              activities: snap.activities || [],
              status: snap.status || 'idle',
              streamingIds: new Set(),
            };
          }
          const running = new Set<string>(data.runningAgentIds || []);
          for (const id of running) {
            if (next[id]) next[id] = { ...next[id], status: 'working' };
          }
          setStateByAgent((prev) => {
            const merged: Record<string, AgentRuntimeState> = { ...prev, ...next };
            for (const a of agents) {
              if (!merged[a.id]) merged[a.id] = newAgentState(a.status);
            }
            return merged;
          });
        } finally {
          setLoading(false);
        }
      });

      const route = (e: MessageEvent) => {
        if (cancelled) return;
        let evt: any;
        try {
          evt = JSON.parse(e.data);
        } catch {
          return;
        }
        const agentId = evt.targetId;
        if (!agentId) return;

        switch (evt.type) {
          case 'agent_status': {
            updateAgent(agentId, (prev) => ({
              ...prev,
              status: evt.payload?.status || prev.status,
            }));
            break;
          }
          case 'assistant_start': {
            const msgId = evt.payload.messageId;
            updateAgent(agentId, (prev) => {
              if (prev.messages.some((m) => m.id === msgId)) return prev;
              return {
                ...prev,
                status: 'working',
                messages: [
                  ...prev.messages,
                  {
                    id: msgId,
                    session_id: agentId,
                    role: 'assistant',
                    content: '',
                    reasoning: '',
                    created_at: evt.timestamp || Date.now(),
                  },
                ],
              };
            });
            break;
          }
          case 'assistant_reasoning': {
            const { messageId, delta } = evt.payload || {};
            updateAgent(agentId, (prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === messageId ? { ...m, reasoning: (m.reasoning || '') + delta } : m
              ),
            }));
            break;
          }
          case 'assistant_delta': {
            const { messageId, delta } = evt.payload || {};
            updateAgent(agentId, (prev) => {
              const exists = prev.messages.some((m) => m.id === messageId);
              if (!exists) {
                return {
                  ...prev,
                  messages: [
                    ...prev.messages,
                    {
                      id: messageId,
                      session_id: agentId,
                      role: 'assistant',
                      content: delta,
                      reasoning: '',
                      created_at: Date.now(),
                    },
                  ],
                };
              }
              return {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === messageId ? { ...m, content: (m.content || '') + delta } : m
                ),
              };
            });
            break;
          }
          case 'assistant_done': {
            const { messageId, content, reasoning, toolCalls } = evt.payload || {};
            updateAgent(agentId, (prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === messageId
                  ? {
                      ...m,
                      content: content ?? m.content,
                      reasoning: reasoning ?? m.reasoning,
                      tool_calls:
                        toolCalls && toolCalls.length > 0
                          ? JSON.stringify(toolCalls)
                          : m.tool_calls,
                    }
                  : m
              ),
            }));
            break;
          }
          case 'tool_call_start': {
            const { activityId, toolCallId, toolName, args } = evt.payload || {};
            updateAgent(agentId, (prev) => {
              if (prev.activities.some((a) => a.id === activityId)) return prev;
              return {
                ...prev,
                activities: [
                  ...prev.activities,
                  {
                    id: activityId,
                    session_id: agentId,
                    tool_call_id: toolCallId,
                    tool_name: toolName,
                    args_json: JSON.stringify(args || {}),
                    result_json: '',
                    status: 'running',
                    created_at: evt.timestamp || Date.now(),
                    updated_at: evt.timestamp || Date.now(),
                  },
                ],
              };
            });
            break;
          }
          case 'tool_call_done': {
            const { activityId, result, status } = evt.payload || {};
            updateAgent(agentId, (prev) => ({
              ...prev,
              activities: prev.activities.map((a) =>
                a.id === activityId
                  ? {
                      ...a,
                      result_json: JSON.stringify(result || {}),
                      status: status || 'completed',
                    }
                  : a
              ),
            }));
            break;
          }
          case 'error': {
            updateAgent(agentId, (prev) => ({
              ...prev,
              status: 'failed',
              messages: [
                ...prev.messages,
                {
                  id: `err_${Date.now()}`,
                  session_id: agentId,
                  role: 'assistant',
                  content: `⚠️ ${evt.payload?.message || 'The agent stopped because of an error.'}`,
                  created_at: Date.now(),
                },
              ],
            }));
            break;
          }
          default:
            break;
        }
      };

      const types = [
        'agent_status',
        'assistant_start',
        'assistant_reasoning',
        'assistant_delta',
        'assistant_done',
        'tool_call_start',
        'tool_call_done',
        'error',
      ];
      for (const t of types) es.addEventListener(t, route as EventListener);

      es.onerror = () => {
        if (!cancelled) {
          es?.close();
          reconnect = setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnect) clearTimeout(reconnect);
      es?.close();
    };
  }, [team.id, agents, updateAgent]);

  const handleSend = async () => {
    if (!selectedAgent) return;
    const text = prompt.trim();
    if (!text) return;
    setPrompt('');
    setSendError('');

    // Optimistic user bubble for the selected agent.
    const tempId = `temp_${Date.now()}`;
    updateAgent(selectedAgent.id, (prev) => ({
      ...prev,
      status: 'working',
      messages: [
        ...prev.messages,
        {
          id: tempId,
          session_id: selectedAgent.id,
          role: 'user',
          content: text,
          created_at: Date.now(),
        },
      ],
    }));

    try {
      const res = await fetch(
        `/api/multi-agent/teams/${team.id}/agents/${selectedAgent.id}/prompt`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text }),
        }
      );
      const data = await res.json();
      if (!data.ok) setSendError(data.error || 'Could not send the message.');
    } catch (err: any) {
      setSendError(err?.message || 'Network error while sending.');
    }
  };

  const handleAbort = async () => {
    if (!selectedAgent) return;
    await fetch(
      `/api/multi-agent/teams/${team.id}/agents/${selectedAgent.id}/abort`,
      { method: 'POST' }
    );
    updateAgent(selectedAgent.id, (prev) => ({ ...prev, status: 'idle' }));
  };

  const selectedRunning = selectedState?.status === 'working';
  const activityByCallId = useMemo(() => {
    const map = new Map<string, ToolActivityItem>();
    for (const act of selectedState?.activities || []) {
      map.set(act.tool_call_id, toToolActivity(act));
    }
    return map;
  }, [selectedState?.activities]);

  const renderSidebarCard = (agent: TeamAgent) => {
    const state = stateByAgent[agent.id];
    const isLeader = agent.role === 'leader';
    const isSelected = agent.id === selectedAgent?.id;
    return (
      <button
        key={agent.id}
        type="button"
        className={`ma-sidebar-card ${isLeader ? 'is-leader' : ''} ${
          isSelected ? 'is-selected' : ''
        }`}
        onClick={() => setSelectedId(agent.id)}
      >
        <AgentLogo src={agent.logo} size={isLeader ? 38 : 32} radius={10} ring={isLeader} />
        <span className="ma-sidebar-card-text">
          <span className="ma-sidebar-card-name">
            {agent.name}
            {isLeader && <span className="ma-role-tag">Leader</span>}
          </span>
          <span className="ma-sidebar-card-sub">
            <AgentStatusDot status={state?.status || agent.status} />
            {statusLabel(state?.status || agent.status)}
            {agent.description ? ` · ${agent.description}` : ''}
          </span>
        </span>
      </button>
    );
  };

  if (loading) {
    return (
      <div className="ma-chat-shell">
        <div className="ma-skeleton-sidebar">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ma-skeleton-card" />
          ))}
        </div>
        <div className="ma-chat-main">
          <div className="ma-skeleton-thread">
            <span className="skeleton skeleton-msg skeleton-msg-line" />
            <span className="skeleton skeleton-msg skeleton-msg-line" />
            <span className="skeleton skeleton-msg skeleton-msg-user" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`ma-chat-shell ${sidebarOpen ? '' : 'is-collapsed'}`}>
      {/* Persistent agent sidebar */}
      {sidebarOpen && (
        <aside className="ma-agent-sidebar" aria-label="Team agents">
          <div className="ma-agent-sidebar-head">
            <button type="button" className="icon-btn" onClick={onBack} title="Back to teams">
              <ArrowLeft size={16} />
            </button>
            <div className="ma-agent-sidebar-title">
              <AgentLogo src={team.logo} size={24} radius={7} />
              <span>{team.name}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              title="Collapse agents"
              onClick={() => setSidebarOpen(false)}
            >
              <PanelLeftClose size={15} />
            </button>
          </div>

          <div className="ma-agent-sidebar-scroll">
            <div className="ma-agent-group-label">
              <Users size={12} /> Team Leader
            </div>
            {agents.filter((a) => a.role === 'leader').map(renderSidebarCard)}
            <div className="ma-agent-group-label" style={{ marginTop: 10 }}>
              Members ({agents.filter((a) => a.role === 'member').length})
            </div>
            {agents.filter((a) => a.role === 'member').map(renderSidebarCard)}
            {agents.filter((a) => a.role === 'member').length === 0 && (
              <div className="ma-empty-hint" style={{ padding: '6px 10px' }}>
                No members yet.
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Main conversation */}
      <div className="ma-chat-main">
        <header className="ma-chat-header">
          {!sidebarOpen && (
            <button
              type="button"
              className="icon-btn"
              title="Show agents"
              onClick={() => setSidebarOpen(true)}
            >
              <PanelLeftOpen size={16} />
            </button>
          )}
          {selectedAgent && (
            <div className="ma-chat-header-agent">
              <AgentLogo src={selectedAgent.logo} size={30} radius={9} ring />
              <div>
                <div className="ma-chat-header-name">
                  {selectedAgent.name}
                  <span className="ma-role-tag">
                    {selectedAgent.role === 'leader' ? 'Leader' : 'Member'}
                  </span>
                </div>
                <div className="ma-chat-header-sub">
                  <AgentStatusDot status={selectedState?.status || selectedAgent.status} />
                  {statusLabel(selectedState?.status || selectedAgent.status)}
                  {selectedAgent.role === 'leader'
                    ? ' · Sending here drives the whole team'
                    : ' · Direct line to this member'}
                </div>
              </div>
            </div>
          )}
          {selectedRunning && (
            <button type="button" className="btn-secondary inline-center ma-abort-btn" onClick={handleAbort}>
              <Square size={12} />
              Stop
            </button>
          )}
        </header>

        <div className="ma-chat-scroll" ref={scrollRef}>
          <div className="ma-chat-inner">
            {(selectedState?.messages || [])
              .filter((m) => m.role === 'user' || m.role === 'assistant')
              .map((msg) => {
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className="msg-user-row ma-fade-in">
                      <div className="msg-user-bubble">{msg.content}</div>
                    </div>
                  );
                }
                let parsedToolCalls: any[] = [];
                if (msg.tool_calls) {
                  try {
                    parsedToolCalls = JSON.parse(msg.tool_calls);
                  } catch {
                    parsedToolCalls = [];
                  }
                }
                return (
                  <div key={msg.id} className="msg-assistant-row ma-fade-in">
                    {msg.reasoning && <div className="reasoning-inline">{msg.reasoning}</div>}
                    {msg.content && <MarkdownRenderer content={msg.content} />}
                    {parsedToolCalls.map((tc: any, idx: number) => {
                      const act =
                        activityByCallId.get(tc.id) || {
                          id: tc.id || `tc_${idx}`,
                          session_id: selectedAgent?.id || '',
                          tool_call_id: tc.id || `tc_${idx}`,
                          tool_name: tc.function?.name || 'tool',
                          args_json: tc.function?.arguments || '{}',
                          result_json: '',
                          status: 'running' as const,
                          created_at: msg.created_at,
                        };
                      return (
                        <ToolInlineCall
                          key={act.id}
                          activity={act}
                          sessionId={selectedAgent?.id}
                        />
                      );
                    })}
                  </div>
                );
              })}

            {(selectedState?.messages || []).filter((m) => m.role === 'user' || m.role === 'assistant')
              .length === 0 && (
              <div className="ma-chat-empty">
                <AgentLogo src={selectedAgent?.logo || '/logo.svg'} size={48} radius={14} />
                <h3>
                  {selectedAgent?.role === 'leader'
                    ? 'Talk to the team leader'
                    : `Chat with ${selectedAgent?.name || 'this member'}`}
                </h3>
                <p>
                  {selectedAgent?.role === 'leader'
                    ? 'Describe the goal. The leader breaks it down, delegates to members, and reports back here.'
                    : 'Send a direct instruction or question. Replies stream here live.'}
                </p>
              </div>
            )}

            {selectedRunning && (
              <div className="thinking-row">
                <div className="spinner" />
                <span>
                  {selectedAgent?.role === 'leader'
                    ? 'Leader is working…'
                    : `${selectedAgent?.name || 'Member'} is working…`}
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="ma-chat-dock">
          {sendError && <div className="ma-send-error">{sendError}</div>}
          <div className="ma-prompt-box">
            <textarea
              rows={1}
              className="ma-prompt-input"
              placeholder={
                selectedAgent?.role === 'leader'
                  ? 'Give the team leader a goal…'
                  : `Message ${selectedAgent?.name || 'member'}…`
              }
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
            />
            <button
              type="button"
              className="ma-send-btn"
              onClick={() => void handleSend()}
              disabled={!prompt.trim()}
              title="Send"
            >
              <Send size={15} />
            </button>
          </div>
          <div className="ma-dock-hint">
            {selectedAgent?.role === 'leader'
              ? 'Sending to the leader runs the whole team.'
              : 'Sending opens a direct line to this agent only.'}
          </div>
        </div>
      </div>
    </div>
  );
};