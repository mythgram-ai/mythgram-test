import React, { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import {
  Settings,
  Menu,
  Gauge,
  Users,
  ArrowRightLeft,
  X,
  MessageSquare,
  PanelLeft,
} from 'lucide-react';
import { PromptBox } from './PromptBox';
import type { UploadedAttachment } from './PromptBox';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ToolInlineCall } from './ToolInlineCall';
import type { ToolActivityItem, PendingInteractiveItem } from './ToolInlineCall';
import { MultiAgentPanel } from './MultiAgentPanel';
import type { TeamParticipant } from './MultiAgentPanel';

const ContextDashboard = lazy(() =>
  import('./ContextDashboard').then((m) => ({ default: m.ContextDashboard }))
);

interface MessageItem {
  id: string;
  session_id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  tool_calls?: string;
  tool_call_id?: string;
  name?: string;
  created_at: number;
}

interface TeamInfo {
  id: string;
  name: string;
  description: string;
  logo: string | null;
}

interface HandoffNotice {
  id: string;
  from: string;
  to: string;
  task: string;
  direction: string;
  timestamp: number;
}

interface MultiAgentTeamChatProps {
  sessionId: string;
  workspace: string;
  activeProvider: string;
  activeModel: string;
  onOpenSettings: () => void;
  onOpenWorkspaceModal: () => void;
  onOpenSidebar: () => void;
  onSessionsChanged: (force?: boolean) => void;
  onLeaveTeamChat?: () => void;
}

/**
 * Team-chat view rendered by the existing ChatPage when the session belongs to a
 * multi-agent team. It reuses the same chat building blocks (PromptBox,
 * MarkdownRenderer, ToolInlineCall) and adds the left-hand team panel.
 */
export const MultiAgentTeamChat: React.FC<MultiAgentTeamChatProps> = ({
  sessionId,
  workspace,
  activeProvider,
  activeModel,
  onOpenSettings,
  onOpenWorkspaceModal,
  onOpenSidebar,
  onSessionsChanged,
}) => {
  const [loading, setLoading] = useState(true);
  const [team, setTeam] = useState<TeamInfo | null>(null);
  const [participants, setParticipants] = useState<TeamParticipant[]>([]);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [sessionTitle, setSessionTitle] = useState('');
  const [sessionWorkspace, setSessionWorkspace] = useState(workspace);
  const [contextTokens, setContextTokens] = useState(0);
  const [contextWindow, setContextWindow] = useState(128000);
  const [sessionModel, setSessionModel] = useState('');
  const [sessionProvider, setSessionProvider] = useState('');
  const [contextOpen, setContextOpen] = useState(false);
  const [handoffs, setHandoffs] = useState<HandoffNotice[]>([]);
  const [error, setError] = useState('');

  const messagesByStream = useRef<Map<string, MessageItem[]>>(new Map());
  const activitiesByStream = useRef<Map<string, ToolActivityItem[]>>(new Map());
  const [, forceRender] = useState(0);
  const bump = useCallback(() => forceRender((n) => n + 1), []);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const selected = useMemo(
    () => participants.find((p) => p.id === selectedPersonaId) || null,
    [participants, selectedPersonaId]
  );
  const selectedStream = selected?.stream_id || sessionId;
  const messages = messagesByStream.current.get(selectedStream) || [];
  const activities = activitiesByStream.current.get(selectedStream) || [];

  const leader = useMemo(() => participants.find((p) => p.is_leader) || null, [participants]);
  const activePersonaIds = useMemo(
    () => participants.filter((p) => p.is_running).map((p) => p.id),
    [participants]
  );

  const setStreamMessages = useCallback((streamId: string, next: MessageItem[]) => {
    messagesByStream.current.set(streamId, next);
    bump();
  }, [bump]);

  const loadParticipantTranscript = useCallback(
    async (personaId: string) => {
      try {
        const res = await fetch(
          `/api/multi-agent/sessions/${sessionId}/participants/${encodeURIComponent(
            personaId
          )}/messages`
        );
        const data = await res.json();
        if (!data.ok) return;
        if (Array.isArray(data.messages)) {
          messagesByStream.current.set(data.stream_id, data.messages);
        }
        if (Array.isArray(data.activities)) {
          activitiesByStream.current.set(data.stream_id, data.activities);
        }
        bump();
      } catch {
        // ignore
      }
    },
    [sessionId, bump]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/multi-agent/sessions/${sessionId}`);
        const data = await res.json();
        if (cancelled) return;
        if (!data.ok) {
          setError(data.error || 'Team chat not found.');
          setLoading(false);
          return;
        }
        setTeam(data.team || null);
        setParticipants(data.participants || []);
        if (data.session) {
          setSessionTitle(data.session.title || data.team?.name || '');
          setSessionWorkspace(data.session.workspace || workspace);
          setSessionModel(data.session.model_id || '');
          setSessionProvider(data.session.provider_id || '');
          setIsRunning(Boolean(data.session.isRunning || data.session.status === 'running'));
        }
        if (Array.isArray(data.messages)) {
          messagesByStream.current.set(sessionId, data.messages);
        }
        if (Array.isArray(data.activities)) {
          activitiesByStream.current.set(sessionId, data.activities);
        }
        const leaderParticipant = (data.participants || []).find(
          (p: TeamParticipant) => p.is_leader
        );
        setSelectedPersonaId(leaderParticipant?.id || data.participants?.[0]?.id || null);
      } catch {
        if (!cancelled) setError('Could not load the team chat.');
      } finally {
        if (!cancelled) {
          setLoading(false);
          bump();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, workspace, bump]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activities.length, isRunning, selectedStream]);

  // Live stream: leader + every member events are forwarded by the team SSE endpoint.
  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: any = null;

    const appendMessage = (streamId: string, message: MessageItem) => {
      const list = messagesByStream.current.get(streamId) || [];
      if (list.some((m) => m.id === message.id)) return;
      messagesByStream.current.set(streamId, [...list, message]);
    };

    const patchMessage = (streamId: string, messageId: string, patch: Partial<MessageItem>) => {
      const list = messagesByStream.current.get(streamId) || [];
      messagesByStream.current.set(
        streamId,
        list.map((m) => (m.id === messageId ? { ...m, ...patch } : m))
      );
    };

    const connect = () => {
      if (cancelled) return;
      es = new EventSource(`/api/multi-agent/sessions/${sessionId}/stream`);

      es.addEventListener('replay_snapshot', (e: MessageEvent) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(e.data);
          if (Array.isArray(data.messages)) messagesByStream.current.set(sessionId, data.messages);
          if (Array.isArray(data.activities))
            activitiesByStream.current.set(sessionId, data.activities);
          if (Array.isArray(data.participants)) setParticipants(data.participants);
          if (data.team) setTeam(data.team);
          if (data.session) {
            setIsRunning(
              Boolean(data.session.isRunning || data.session.status === 'running')
            );
            if (data.session.title) setSessionTitle(data.session.title);
            if (data.session.workspace) setSessionWorkspace(data.session.workspace);
          }
          bump();
        } catch {
          // ignore
        }
      });

      es.addEventListener('session_status', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        setIsRunning(evt.payload?.status === 'running');
        onSessionsChanged(true);
      });

      es.addEventListener('multi_agent_status', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        setParticipants((prev) =>
          prev.map((participant) =>
            participant.name === p.personaName
              ? { ...participant, is_running: p.status === 'running' }
              : participant
          )
        );
        if (p.status === 'running') setIsRunning(true);
      });

      es.addEventListener('multi_agent_handoff', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        setHandoffs((prev) => [
          ...prev,
          {
            id: `handoff_${evt.timestamp}_${prev.length}`,
            from: p.from || 'agent',
            to: p.to || 'agent',
            task: p.task || '',
            direction: p.direction || 'to_member',
            timestamp: evt.timestamp || Date.now(),
          },
        ]);
      });

      es.addEventListener('context_usage', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        if (p.contextWindow) setContextWindow(p.contextWindow);
        if (p.streamId && p.streamId !== sessionId) return;
        if (typeof p.contextTokens === 'number') setContextTokens(p.contextTokens);
      });

      es.addEventListener('assistant_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        const streamId = evt.sessionId || sessionId;
        setIsRunning(true);
        appendMessage(streamId, {
          id: p.messageId,
          session_id: streamId,
          role: 'assistant',
          content: '',
          reasoning: '',
          created_at: evt.timestamp || Date.now(),
        });
        bump();
      });

      es.addEventListener('assistant_delta', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        const streamId = evt.sessionId || sessionId;
        const list = messagesByStream.current.get(streamId) || [];
        const existing = list.find((m) => m.id === p.messageId);
        if (!existing) {
          appendMessage(streamId, {
            id: p.messageId,
            session_id: streamId,
            role: 'assistant',
            content: p.delta || '',
            reasoning: '',
            created_at: Date.now(),
          });
        } else {
          patchMessage(streamId, p.messageId, {
            content: (existing.content || '') + (p.delta || ''),
          });
        }
        bump();
      });

      es.addEventListener('assistant_reasoning', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        const streamId = evt.sessionId || sessionId;
        const list = messagesByStream.current.get(streamId) || [];
        const existing = list.find((m) => m.id === p.messageId);
        if (existing) {
          patchMessage(streamId, p.messageId, {
            reasoning: (existing.reasoning || '') + (p.delta || ''),
          });
          bump();
        }
      });

      es.addEventListener('assistant_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        const streamId = evt.sessionId || sessionId;
        patchMessage(streamId, p.messageId, {
          content: p.content ?? '',
          reasoning: p.reasoning ?? '',
          tool_calls:
            p.toolCalls && p.toolCalls.length > 0 ? JSON.stringify(p.toolCalls) : undefined,
        });
        bump();
      });

      es.addEventListener('tool_call_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        const streamId = evt.sessionId || sessionId;
        const list = activitiesByStream.current.get(streamId) || [];
        if (!list.some((a) => a.id === p.activityId)) {
          activitiesByStream.current.set(streamId, [
            ...list,
            {
              id: p.activityId,
              session_id: streamId,
              tool_call_id: p.toolCallId,
              tool_name: p.toolName,
              args_json: JSON.stringify(p.args || {}),
              result_json: '',
              status: 'running',
              created_at: evt.timestamp || Date.now(),
            },
          ]);
        }
        bump();
      });

      es.addEventListener('tool_call_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        const streamId = evt.sessionId || sessionId;
        const list = activitiesByStream.current.get(streamId) || [];
        activitiesByStream.current.set(
          streamId,
          list.map((a) =>
            a.id === p.activityId
              ? { ...a, result_json: JSON.stringify(p.result || {}), status: p.status || 'completed' }
              : a
          )
        );
        bump();
      });

      es.addEventListener('error', (e) => {
        const raw = (e as MessageEvent).data;
        if (!raw) return;
        let message = 'The agent stopped because of an error.';
        try {
          const evt = JSON.parse(raw);
          message = evt.payload?.message || message;
        } catch {
          // ignore
        }
        setIsRunning(false);
        setError(message);
      });

      es.onerror = () => {
        if (cancelled) return;
        es?.close();
        reconnectTimer = setTimeout(connect, 2500);
      };
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [sessionId, bump, onSessionsChanged]);

  const handleSelectParticipant = useCallback(
    (personaId: string) => {
      setSelectedPersonaId(personaId);
      // Lazy on-demand transcript: only fetch a member the first time it is opened.
      const participant = participants.find((p) => p.id === personaId);
      if (!participant) return;
      if (messagesByStream.current.has(participant.stream_id)) return;
      void loadParticipantTranscript(personaId);
    },
    [participants, loadParticipantTranscript]
  );

  const handleSendPrompt = async (attachments: UploadedAttachment[]) => {
    const text = prompt.trim();
    if (!text) return;
    setPrompt('');
    setIsRunning(true);
    setError('');

    const streamId = selectedStream;
    const tempId = `temp_${Date.now()}`;
    const list = messagesByStream.current.get(streamId) || [];
    messagesByStream.current.set(streamId, [
      ...list,
      {
        id: tempId,
        session_id: streamId,
        role: 'user',
        content: text,
        created_at: Date.now(),
      },
    ]);
    bump();

    try {
      const res = await fetch(`/api/multi-agent/sessions/${sessionId}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          targetId: selectedPersonaId || undefined,
          workspace: sessionWorkspace,
          providerId: activeProvider,
          modelId: activeModel,
        }),
      });
      const data = await res.json();
      if (!data.ok) setError(data.error || 'Failed to send the message.');
      if (data.session?.title) setSessionTitle(data.session.title);
      onSessionsChanged(true);
    } catch {
      setError('Could not reach the server.');
      setIsRunning(false);
    }
  };

  const handleAbort = async () => {
    await fetch(`/api/multi-agent/sessions/${sessionId}/abort`, { method: 'POST' });
    setIsRunning(false);
    setParticipants((prev) => prev.map((p) => ({ ...p, is_running: false })));
  };

  const activityByCallId = useMemo(() => {
    const map = new Map<string, ToolActivityItem>();
    for (const act of activities) map.set(act.tool_call_id, act);
    return map;
  }, [activities]);

  const contextPct =
    contextWindow > 0 ? Math.min(100, Math.round((contextTokens / contextWindow) * 1000) / 10) : 0;

  const noopInteractive = async () => {};

  return (
    <main className="main-canvas ma-chat-canvas">
      <header className="main-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            aria-label="Open navigation"
            onClick={onOpenSidebar}
          >
            <Menu size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            title={panelOpen ? 'Hide team panel' : 'Show team panel'}
            onClick={() => setPanelOpen((open) => !open)}
          >
            <PanelLeft size={16} />
          </button>
          <div className="app-topbar-brand">
            <Users size={14} />
            <span>{team?.name || 'Multi-Agent Team'}</span>
            <span className="version-block">
              {selected ? selected.name : 'leader'}
            </span>
          </div>
        </div>
        <div className="topbar-right">
          <button
            type="button"
            className="topbar-btn context-trigger"
            onClick={() => setContextOpen(true)}
            title="Open context window dashboard"
          >
            <Gauge size={13} />
            <span>Context</span>
            <span className="context-trigger-pct">{contextPct}%</span>
          </button>
          <button type="button" className="topbar-btn" onClick={onOpenSettings}>
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <div className="ma-chat-body">
        {panelOpen && (
          <>
            <div
              className="ma-panel-overlay"
              aria-hidden="true"
              onClick={() => setPanelOpen(false)}
            />
            <aside className="ma-chat-side-panel">
              <div className="ma-chat-side-top">
                <span className="ma-session-title" title={sessionTitle}>
                  {sessionTitle || 'Team chat'}
                </span>
                <button
                  type="button"
                  className="icon-btn ma-panel-close"
                  aria-label="Close team panel"
                  onClick={() => setPanelOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>
              <MultiAgentPanel
                teamName={team?.name || 'Multi-Agent Team'}
                teamLogo={team?.logo}
                participants={participants}
                selectedPersonaId={selectedPersonaId}
                activePersonaIds={activePersonaIds}
                onSelect={handleSelectParticipant}
                onClose={() => setPanelOpen(false)}
              />
            </aside>
          </>
        )}

        <div className="chat-conversation-column">
          <div className="chat-messages-scroll">
            <div className="chat-messages-inner">
              {loading && (
                <div className="thinking-row">
                  <div className="spinner" />
                  <span>Loading team chat...</span>
                </div>
              )}

              {!loading && selected && (
                <div className="ma-chat-persona-banner">
                  <span className="ma-avatar is-leader" style={{ width: 24, height: 24 }}>
                    <img src={selected.logo || '/logo.svg'} alt="" />
                  </span>
                  <span>
                    Chatting with <strong>{selected.name}</strong>
                    {selected.is_leader ? ' (team leader)' : ' (team member)'}
                  </span>
                </div>
              )}

              {error && (
                <div className="ma-chat-error" role="status">
                  {error}
                  <button type="button" onClick={() => setError('')}>
                    <X size={12} />
                  </button>
                </div>
              )}

              {messages
                .filter((m) => m.role === 'user' || m.role === 'assistant')
                .map((msg) =>
                  msg.role === 'user' ? (
                    <div className="msg-user-row" key={msg.id}>
                      <div className="msg-user-bubble">{msg.content}</div>
                    </div>
                  ) : (
                    <div className="msg-assistant-row" key={msg.id}>
                      {msg.reasoning && <div className="reasoning-inline">{msg.reasoning}</div>}
                      {msg.content && <MarkdownRenderer content={msg.content} />}
                      {(msg.tool_calls
                        ? (() => {
                            try {
                              return JSON.parse(msg.tool_calls);
                            } catch {
                              return [];
                            }
                          })()
                        : []
                      ).map((tc: any, idx: number) => {
                        const act = activityByCallId.get(tc.id) || {
                          id: tc.id || `tc_${idx}`,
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
                            sessionId={msg.session_id}
                            subAgentRuns={[]}
                            pendingInteractions={[] as PendingInteractiveItem[]}
                            onInspectInComputer={() => {}}
                            onOpenArtifactTab={() => {}}
                            onOpenSubAgentTab={() => {}}
                            onOpenSlidesTab={() => {}}
                            onOpenBrowserTab={() => {}}
                            onSubmitInteractive={noopInteractive}
                          />
                        );
                      })}
                    </div>
                  )
                )}

              {handoffs.map((notice) => (
                <div className="ma-handoff-row" key={notice.id}>
                  <ArrowRightLeft size={12} />
                  <span>
                    <strong>{notice.from}</strong> handed off to <strong>{notice.to}</strong>
                  </span>
                  {notice.task && <span className="ma-handoff-task">{notice.task}</span>}
                </div>
              ))}

              {(isRunning || participants.some((p) => p.is_running)) && (
                <div className="thinking-row">
                  <div className="spinner" />
                  <span>
                    {selected?.is_running
                      ? `${selected.name} is working...`
                      : 'The team is working...'}
                  </span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          <div className="chat-prompt-dock">
            <div className="prompt-wrapper">
              <PromptBox
                prompt={prompt}
                onChangePrompt={setPrompt}
                onSubmit={handleSendPrompt}
                onAbort={handleAbort}
                isRunning={isRunning || participants.some((p) => p.is_running)}
                workspace={sessionWorkspace}
                onOpenWorkspaceModal={onOpenWorkspaceModal}
                activeProvider={activeProvider}
                activeModel={activeModel}
                onOpenSettingsModal={onOpenSettings}
              />
            </div>
          </div>
        </div>
      </div>

      {contextOpen && (
        <Suspense fallback={null}>
          <ContextDashboard
            usedTokens={contextTokens}
            contextWindow={contextWindow}
            provider={sessionProvider || activeProvider}
            model={sessionModel || activeModel}
            messageCount={messages.length}
            toolCallCount={activities.length}
            isRunning={isRunning}
            onClose={() => setContextOpen(false)}
          />
        </Suspense>
      )}

      {!loading && participants.length === 0 && (
        <div className="ma-chat-empty">
          <MessageSquare size={18} />
          <span>This team chat has no participants yet.</span>
        </div>
      )}
    </main>
  );
};

export default MultiAgentTeamChat;