import React, {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  lazy,
  Suspense,
} from 'react';
import {
  Settings,
  Monitor,
  Globe,
  FolderTree,
  Terminal as TerminalIcon,
  PanelRight,
  Gauge,
  Menu,
  X,
  Layers,
  Bot,
  Presentation,
  ListTodo,
  Sparkles,
  PauseCircle,
  Brain,
  Users,
} from 'lucide-react';
import { PromptBox } from '../components/PromptBox';
import type { UploadedAttachment } from '../components/PromptBox';
import { MarkdownRenderer } from '../components/MarkdownRenderer';
import { ToolInlineCall } from '../components/ToolInlineCall';
import type {
  ToolActivityItem,
  PendingInteractiveItem,
} from '../components/ToolInlineCall';
import type { SubAgentRunItem } from '../components/SubAgentTab';
import type { MultiAgentTeamView } from '../lib/multiAgents';
import { MULTI_AGENT_LEADER_ID } from '../lib/multiAgents';

const ComputerTab = lazy(() =>
  import('../components/ComputerTab').then((m) => ({ default: m.ComputerTab }))
);
const BrowserTab = lazy(() =>
  import('../components/BrowserTab').then((m) => ({ default: m.BrowserTab }))
);
const FilesTab = lazy(() =>
  import('../components/FilesTab').then((m) => ({ default: m.FilesTab }))
);
const TerminalTab = lazy(() =>
  import('../components/TerminalTab').then((m) => ({ default: m.TerminalTab }))
);
const ArtifactTab = lazy(() =>
  import('../components/ArtifactTab').then((m) => ({ default: m.ArtifactTab }))
);
const SubAgentTab = lazy(() =>
  import('../components/SubAgentTab').then((m) => ({ default: m.SubAgentTab }))
);
const SlidesTab = lazy(() =>
  import('../components/SlidesTab').then((m) => ({ default: m.SlidesTab }))
);
const ContextDashboard = lazy(() =>
  import('../components/ContextDashboard').then((m) => ({ default: m.ContextDashboard }))
);
const SummaryAgentModal = lazy(() =>
  import('../components/SummaryAgentModal').then((m) => ({ default: m.SummaryAgentModal }))
);
const preloadSummaryAgentModal = () => {
  void import('../components/SummaryAgentModal');
};
const MemoryAgentModal = lazy(() =>
  import('../components/MemoryAgentModal').then((m) => ({ default: m.MemoryAgentModal }))
);
const preloadMemoryAgentModal = () => {
  void import('../components/MemoryAgentModal');
};
const MultiAgentRail = lazy(() =>
  import('../components/MultiAgentRail').then((m) => ({ default: m.MultiAgentRail }))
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

interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: 'low' | 'medium' | 'high';
}

interface ChatPageProps {
  sessionId: string;
  workspace: string;
  activeProvider: string;
  activeModel: string;
  multiAgentTeamId?: string | null;
  onOpenSettings: () => void;
  onOpenWorkspaceModal: () => void;
  onOpenSidebar: () => void;
  onSessionsChanged: (force?: boolean) => void;
}

export type RightTabType =
  | 'computer'
  | 'browser'
  | 'files'
  | 'terminal'
  | 'artifacts'
  | 'subagents'
  | 'slides';

const UserMessageRow: React.FC<{ msg: MessageItem }> = React.memo(({ msg }) => {
  const displayContent = msg.content.split('\n\n[System Attachment Notice:')[0];
  return (
    <div className="msg-user-row">
      <div className="msg-user-bubble">{displayContent}</div>
    </div>
  );
});

interface AssistantMessageRowProps {
  msg: MessageItem;
  sessionId: string;
  activityByCallId: Map<string, ToolActivityItem>;
  subAgentRuns: SubAgentRunItem[];
  pendingInteractions: PendingInteractiveItem[];
  onInspect: (activity: ToolActivityItem) => void;
  onOpenArtifactTab: (artifactId: string) => void;
  onOpenSubAgentTab: (runId: string) => void;
  onOpenSlidesTab: (projectId: string) => void;
  onOpenBrowserTab: (url: string) => void;
  onSubmitInteractive: (promptId: string, response: any) => Promise<void>;
}

const AssistantMessageRow: React.FC<AssistantMessageRowProps> = React.memo(
  ({
    msg,
    sessionId,
    activityByCallId,
    subAgentRuns,
    pendingInteractions,
    onInspect,
    onOpenArtifactTab,
    onOpenSubAgentTab,
    onOpenSlidesTab,
    onOpenBrowserTab,
    onSubmitInteractive,
  }) => {
    let parsedToolCalls: any[] = [];
    if (msg.tool_calls) {
      try {
        parsedToolCalls = JSON.parse(msg.tool_calls);
      } catch {
        parsedToolCalls = [];
      }
    }

    return (
      <div className="msg-assistant-row">
        {msg.reasoning && (
          <div className="reasoning-inline">{msg.reasoning}</div>
        )}
        {msg.content && <MarkdownRenderer content={msg.content} />}

        {parsedToolCalls.map((tc: any, idx: number) => {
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
              sessionId={sessionId}
              subAgentRuns={subAgentRuns}
              pendingInteractions={pendingInteractions}
              onInspectInComputer={onInspect}
              onOpenArtifactTab={onOpenArtifactTab}
              onOpenSubAgentTab={onOpenSubAgentTab}
              onOpenSlidesTab={onOpenSlidesTab}
              onOpenBrowserTab={onOpenBrowserTab}
              onSubmitInteractive={onSubmitInteractive}
            />
          );
        })}
      </div>
    );
  }
);

const PanelFallback: React.FC = () => (
  <div className="panel-loading">
    <div className="spinner" />
    <span>Loading panel...</span>
  </div>
);

export const ChatPage: React.FC<ChatPageProps> = ({
  sessionId,
  workspace,
  activeProvider,
  activeModel,
  multiAgentTeamId,
  onOpenSettings,
  onOpenWorkspaceModal,
  onOpenSidebar,
  onSessionsChanged,
}) => {
  const [prompt, setPrompt] = useState('');
  const [loadingReplay, setLoadingReplay] = useState(true);
  const [isRunning, setIsRunning] = useState(false);
  const [isThinkingNetwork, setIsThinkingNetwork] = useState(false);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [activities, setActivities] = useState<ToolActivityItem[]>([]);
  const [subAgentRuns, setSubAgentRuns] = useState<SubAgentRunItem[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [pendingInteractions, setPendingInteractions] = useState<
    PendingInteractiveItem[]
  >([]);
  const [contextTokens, setContextTokens] = useState(0);
  const [contextWindow, setContextWindow] = useState(128000);
  const [sessionModel, setSessionModel] = useState('');
  const [sessionProvider, setSessionProvider] = useState('');
  const [contextOpen, setContextOpen] = useState(false);
  const [summaryModalOpen, setSummaryModalOpen] = useState(false);
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [memoryAgentEnabled, setMemoryAgentEnabled] = useState(true);
  const [memoryAgentRunning, setMemoryAgentRunning] = useState(false);
  const [contextRunsCount, setContextRunsCount] = useState(0);
  const [isSummaryStreaming, setIsSummaryStreaming] = useState(false);
  const [pausedContextLabel, setPausedContextLabel] = useState<string | null>(null);
  const [sessionWorkspace, setSessionWorkspace] = useState(workspace);

  // Multi-agent team chat state. The existing chat UI is reused: selecting a
  // leader/member only swaps the stream that the chat is connected to.
  const [maTeamId, setMaTeamId] = useState<string | null>(multiAgentTeamId || null);
  const [maTeam, setMaTeam] = useState<MultiAgentTeamView | null>(null);
  const [maActiveAgentId, setMaActiveAgentId] = useState<string>(MULTI_AGENT_LEADER_ID);
  const isMultiAgent = Boolean(maTeamId && maTeam);
  const maActiveAgent =
    maTeam && maActiveAgentId !== MULTI_AGENT_LEADER_ID
      ? maTeam.members.find((m) => m.id === maActiveAgentId) || null
      : null;
  const maActiveAgentName =
    maActiveAgent?.name || maTeam?.leader.name || 'Team Leader';
  const maActiveStreamId = maTeamId
    ? maActiveAgentId === MULTI_AGENT_LEADER_ID
      ? sessionId
      : `${sessionId}::${maActiveAgentId}`
    : null;

  // Right Panel State
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [rightTab, setRightTab] = useState<RightTabType>('computer');
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [selectedSubAgentRunId, setSelectedSubAgentRunId] = useState<string | null>(null);
  const [selectedSlideProjectId, setSelectedSlideProjectId] = useState<string | null>(null);
  const [embeddedBrowserUrl, setEmbeddedBrowserUrl] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (multiAgentTeamId) setMaTeamId(multiAgentTeamId);
  }, [multiAgentTeamId]);

  useEffect(() => {
    if (!maTeamId) {
      setMaTeam(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/multi-agent/teams/${encodeURIComponent(maTeamId)}`
        );
        const data = await res.json();
        if (!cancelled && data?.team) {
          setMaTeam(data.team);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [maTeamId]);

  useEffect(() => {
    if (!maTeam) return;
    if (
      maActiveAgentId !== MULTI_AGENT_LEADER_ID &&
      !maTeam.members.some((m) => m.id === maActiveAgentId)
    ) {
      setMaActiveAgentId(MULTI_AGENT_LEADER_ID);
    }
  }, [maTeam, maActiveAgentId]);

  useEffect(() => {
    scrollToBottom();
  }, [messages, activities, isRunning, pendingInteractions]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRightPanelOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const onMemorySettings = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.settings) {
        setMemoryAgentEnabled(Boolean(detail.settings.enabled));
      }
    };
    window.addEventListener(
      'mythgram:memory-agent-settings-updated',
      onMemorySettings as EventListener
    );
    return () =>
      window.removeEventListener(
        'mythgram:memory-agent-settings-updated',
        onMemorySettings as EventListener
      );
  }, []);

  // Connect to SSE stream with automatic reconnection & seamless refresh replay
  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    let reconnectTimer: any = null;

    setLoadingReplay(true);
    setMessages([]);
    setActivities([]);
    setSubAgentRuns([]);
    setTodos([]);
    setPendingInteractions([]);
    setContextRunsCount(0);
    setIsSummaryStreaming(false);
    setPausedContextLabel(null);

    const streamUrl =
      maTeamId && maActiveAgentId !== MULTI_AGENT_LEADER_ID
        ? `/api/multi-agent/chats/${encodeURIComponent(
            sessionId
          )}/agents/${encodeURIComponent(maActiveAgentId)}/stream`
        : `/api/sessions/${sessionId}/stream`;

    const connectSSE = () => {
      if (cancelled) return;
      es = new EventSource(streamUrl);

      es.addEventListener('replay_snapshot', (e: MessageEvent) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(e.data);
          if (data.multiAgent?.team) {
            setMaTeam(data.multiAgent.team);
            setMaTeamId(data.multiAgent.teamId || data.multiAgent.team.id);
          } else if (
            data.session?.origin === 'multi_agent' &&
            data.session?.schedule_id
          ) {
            setMaTeamId((prev) => prev || data.session.schedule_id);
          }
          if (data.session) {
            setIsRunning(
              data.multiAgent
                ? Boolean(data.session.isRunning)
                : Boolean(data.session.isRunning || data.session.status === 'running')
            );
            setContextTokens(data.session.context_tokens || 0);
            setContextWindow(data.session.contextWindow || 128000);
            if (data.session.model_id) setSessionModel(data.session.model_id);
            if (data.session.provider_id) setSessionProvider(data.session.provider_id);
            if (data.session.workspace) {
              setSessionWorkspace(data.session.workspace);
            }
          }
          if (Array.isArray(data.messages)) {
            setMessages(data.messages);
          }
          if (Array.isArray(data.activities)) {
            setActivities(data.activities);
            if (data.activities.length > 0) {
              setRightPanelOpen(true);
            }
          }
          if (Array.isArray(data.subAgentRuns)) {
            setSubAgentRuns(data.subAgentRuns);
          }
          if (Array.isArray(data.todos)) {
            setTodos(data.todos);
          }
          if (Array.isArray(data.pendingInteractions)) {
            setPendingInteractions(data.pendingInteractions);
          }
          if (Array.isArray(data.contextRuns)) {
            setContextRunsCount(data.contextRuns.length);
            setIsSummaryStreaming(
              data.contextRuns.some((r: any) => r.status === 'running')
            );
          }
          if (Array.isArray(data.contextPaused) && data.contextPaused.length > 0) {
            const first = data.contextPaused[0];
            setPausedContextLabel(
              first.method === 'compact'
                ? `${first.agentName} paused — Summary Agent compacting context…`
                : `${first.agentName} paused — Sliding Window pruning 30%…`
            );
          } else {
            setPausedContextLabel(null);
          }
          if (data.memoryAgent) {
            setMemoryAgentEnabled(Boolean(data.memoryAgent.settings?.enabled));
            setMemoryAgentRunning(
              Boolean(data.memoryAgent.running || data.memoryAgent.timing?.running)
            );
          }
        } finally {
          setLoadingReplay(false);
          setIsThinkingNetwork(false);
        }
      });

      es.addEventListener('session_status', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const status = evt.payload?.status;
        setIsRunning(status === 'running');
        if (status !== 'running') {
          setIsThinkingNetwork(false);
        }
        onSessionsChanged(true);
      });

      es.addEventListener('context_usage', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        if (evt.payload?.contextTokens !== undefined) {
          setContextTokens(evt.payload.contextTokens);
        }
        if (evt.payload?.contextWindow !== undefined) {
          setContextWindow(evt.payload.contextWindow);
        }
      });

      es.addEventListener('context_management', (e: MessageEvent) => {
        try {
          const wrapper = JSON.parse(e.data);
          const ctxEvt = wrapper.payload || wrapper;
          const evtType = ctxEvt?.type;
          if (evtType === 'context_agent_paused') {
            const p = ctxEvt.payload || {};
            setPausedContextLabel(
              p.method === 'compact'
                ? `${p.agentName || 'Agent'} paused — Summary Agent compacting context…`
                : `${p.agentName || 'Agent'} paused — Sliding Window pruning 30%…`
            );
            setIsSummaryStreaming(true);
          } else if (evtType === 'context_agent_resumed') {
            setPausedContextLabel(null);
            setIsSummaryStreaming(false);
          } else if (evtType === 'context_run_start') {
            setContextRunsCount((c) => c + 1);
            setIsSummaryStreaming(true);
          } else if (evtType === 'context_run_done' || evtType === 'context_run_error') {
            setIsSummaryStreaming(false);
            setPausedContextLabel(null);
          }
        } catch {
          // ignore
        }
      });

      es.addEventListener('memory_agent_status', (e: MessageEvent) => {
        try {
          const evt = JSON.parse(e.data);
          const status = evt?.payload?.status;
          setMemoryAgentRunning(status === 'running');
        } catch {
          // ignore
        }
      });

      es.addEventListener('network_waiting', () => {
        setIsThinkingNetwork(true);
        setIsRunning(true);
      });

      es.addEventListener('ui_action', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { action, data } = evt.payload || {};
        if (action === 'open_browser' && data?.url) {
          setEmbeddedBrowserUrl(data.url);
          setRightPanelOpen(true);
          setRightTab('browser');
        } else if (action === 'open_artifact' && data?.artifact_id) {
          setSelectedArtifactId(data.artifact_id);
          setRightPanelOpen(true);
          setRightTab('artifacts');
        } else if (action === 'open_slides' && data?.project_ids?.[0]) {
          setSelectedSlideProjectId(data.project_ids[0]);
          setRightPanelOpen(true);
          setRightTab('slides');
        } else if (action === 'todos_updated' && Array.isArray(data?.todos)) {
          setTodos(data.todos);
        }
      });

      es.addEventListener('sub_agent_status', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload || {};
        setSubAgentRuns((prev) => {
          const exists = prev.some((r) => r.id === p.runId);
          if (!exists) {
            return [
              ...prev,
              {
                id: p.runId,
                parent_session_id: sessionId,
                parent_tool_call_id: p.parentToolCallId || '',
                agent_name: p.agentName || 'sub-agent',
                task: p.task || '',
                status: p.status || 'running',
                final_output: p.finalOutput || '',
                output_file_path: p.outputFilePath,
                created_at: evt.timestamp || Date.now(),
                updated_at: evt.timestamp || Date.now(),
              },
            ];
          }
          return prev.map((r) =>
            r.id === p.runId
              ? {
                  ...r,
                  status: p.status || r.status,
                  final_output: p.finalOutput ?? r.final_output,
                  output_file_path: p.outputFilePath ?? r.output_file_path,
                  updated_at: evt.timestamp || Date.now(),
                }
              : r
          );
        });
      });

      es.addEventListener('interactive_request', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload;
        if (!p?.promptId) return;
        setPendingInteractions((prev) => {
          if (prev.some((item) => item.promptId === p.promptId)) return prev;
          return [
            ...prev,
            {
              promptId: p.promptId,
              toolCallId: p.toolCallId,
              activityId: p.activityId,
              kind: p.kind,
              data: p.data,
              createdAt: evt.timestamp || Date.now(),
            },
          ];
        });
      });

      es.addEventListener('interactive_resolved', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const p = evt.payload;
        setPendingInteractions((prev) =>
          prev.filter((item) => item.promptId !== p?.promptId)
        );
      });

      es.addEventListener('error', (e) => {
        const data = (e as MessageEvent).data;
        if (!data) return;
        let message = 'The agent stopped because of an error.';
        try {
          const evt = JSON.parse(data);
          message = evt.payload?.message || message;
        } catch {
          // ignore
        }
        setIsRunning(false);
        setIsThinkingNetwork(false);
        setMessages((prev) => [
          ...prev,
          {
            id: `error_${Date.now()}`,
            session_id: sessionId,
            role: 'assistant',
            content: `⚠️ ${message}`,
            created_at: Date.now(),
          },
        ]);
        onSessionsChanged(true);
      });

      es.addEventListener('assistant_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const msgId = evt.payload.messageId;
        setIsRunning(true);
        setIsThinkingNetwork(false);
        setMessages((prev) => {
          if (prev.some((m) => m.id === msgId)) return prev;
          return [
            ...prev,
            {
              id: msgId,
              session_id: sessionId,
              role: 'assistant',
              content: '',
              reasoning: '',
              created_at: evt.timestamp || Date.now(),
            },
          ];
        });
      });

      es.addEventListener('assistant_reasoning', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { messageId, delta } = evt.payload;
        setIsThinkingNetwork(false);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? { ...m, reasoning: (m.reasoning || '') + delta }
              : m
          )
        );
      });

      es.addEventListener('assistant_delta', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { messageId, delta } = evt.payload;
        setIsThinkingNetwork(false);
        setMessages((prev) => {
          const exists = prev.some((m) => m.id === messageId);
          if (!exists) {
            return [
              ...prev,
              {
                id: messageId,
                session_id: sessionId,
                role: 'assistant',
                content: delta,
                reasoning: '',
                created_at: Date.now(),
              },
            ];
          }
          return prev.map((m) =>
            m.id === messageId ? { ...m, content: (m.content || '') + delta } : m
          );
        });
      });

      es.addEventListener('assistant_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { messageId, content, reasoning, toolCalls } = evt.payload;
        setMessages((prev) =>
          prev.map((m) =>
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
          )
        );
      });

      es.addEventListener('tool_call_start', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { activityId, toolCallId, toolName, args } = evt.payload;
        const newAct: ToolActivityItem = {
          id: activityId,
          session_id: sessionId,
          tool_call_id: toolCallId,
          tool_name: toolName,
          args_json: JSON.stringify(args || {}),
          result_json: '',
          status: 'running',
          created_at: evt.timestamp || Date.now(),
        };
        setActivities((prev) => {
          const exists = prev.some((a) => a.id === activityId);
          return exists ? prev : [...prev, newAct];
        });

        setRightPanelOpen(true);
        if (toolName === 'embed_url' && args?.url) {
          setEmbeddedBrowserUrl(args.url);
          setRightTab('browser');
        } else if (toolName === 'show_artifact_to_user' && args?.artifact_id) {
          setSelectedArtifactId(args.artifact_id);
          setRightTab('artifacts');
        } else if (toolName === 'present_slides' && args?.project_ids?.[0]) {
          setSelectedSlideProjectId(args.project_ids[0]);
          setRightTab('slides');
        } else {
          setSelectedActivityId(activityId);
        }
      });

      es.addEventListener('tool_call_done', (e: MessageEvent) => {
        const evt = JSON.parse(e.data);
        const { activityId, toolName, result, status } = evt.payload;
        setActivities((prev) =>
          prev.map((a) =>
            a.id === activityId
              ? {
                  ...a,
                  result_json: JSON.stringify(result || {}),
                  status: status || 'completed',
                }
              : a
          )
        );
        if (
          toolName !== 'embed_url' &&
          toolName !== 'show_artifact_to_user' &&
          toolName !== 'present_slides'
        ) {
          setSelectedActivityId(activityId);
        }
      });

      es.onerror = () => {
        if (!cancelled) {
          es?.close();
          reconnectTimer = setTimeout(connectSSE, 2000);
        }
      };
    };

    connectSSE();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [sessionId, maTeamId, maActiveAgentId]);

  const handleSendPrompt = async (attachments: UploadedAttachment[]) => {
    const text = prompt;
    setPrompt('');
    setIsRunning(true);

    const tempUserMsg: MessageItem = {
      id: `temp_${Date.now()}`,
      session_id: sessionId,
      role: 'user',
      content: text,
      created_at: Date.now(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);

    const promptUrl =
      maTeamId && maActiveAgentId !== MULTI_AGENT_LEADER_ID
        ? `/api/multi-agent/chats/${encodeURIComponent(
            sessionId
          )}/agents/${encodeURIComponent(maActiveAgentId)}/prompt`
        : maTeamId
        ? `/api/multi-agent/chats/${encodeURIComponent(
            sessionId
          )}/agents/${MULTI_AGENT_LEADER_ID}/prompt`
        : `/api/sessions/${sessionId}/prompt`;

    const attemptSend = async () => {
      while (true) {
        try {
          const res = await fetch(promptUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: text,
              workspace: sessionWorkspace,
              providerId: activeProvider,
              modelId: activeModel,
              attachments,
            }),
          });
          if (res.ok) {
            onSessionsChanged(true);
            break;
          }
          break;
        } catch {
          setIsThinkingNetwork(true);
          await new Promise((r) => setTimeout(r, 2500));
        }
      }
    };

    attemptSend();
  };

  const handleAbort = async () => {
    const abortUrl = maTeamId
      ? `/api/multi-agent/chats/${encodeURIComponent(
          sessionId
        )}/agents/${encodeURIComponent(maActiveAgentId)}/abort`
      : `/api/sessions/${sessionId}/abort`;
    await fetch(abortUrl, { method: 'POST' });
    setIsRunning(false);
    setIsThinkingNetwork(false);
  };

  const handleSubmitInteractive = useCallback(
    async (promptId: string, response: any) => {
      await fetch(`/api/sessions/${sessionId}/interactive-response`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ promptId, response }),
      });
      setPendingInteractions((prev) =>
        prev.filter((item) => item.promptId !== promptId)
      );
    },
    [sessionId]
  );

  // Map tool_call_id -> ToolActivityItem for inline rendering
  const activityByCallId = useMemo(() => {
    const map = new Map<string, ToolActivityItem>();
    for (const act of activities) {
      map.set(act.tool_call_id, act);
    }
    return map;
  }, [activities]);

  const handleInspect = useCallback((activity: ToolActivityItem) => {
    setRightPanelOpen(true);
    setRightTab('computer');
    setSelectedActivityId(activity.id);
  }, []);

  const handleOpenArtifactTab = useCallback((artifactId: string) => {
    setSelectedArtifactId(artifactId);
    setRightPanelOpen(true);
    setRightTab('artifacts');
  }, []);

  const handleOpenSubAgentTab = useCallback((runId: string) => {
    setSelectedSubAgentRunId(runId);
    setRightPanelOpen(true);
    setRightTab('subagents');
  }, []);

  const handleOpenSlidesTab = useCallback((projectId: string) => {
    setSelectedSlideProjectId(projectId);
    setRightPanelOpen(true);
    setRightTab('slides');
  }, []);

  const handleOpenBrowserTab = useCallback((url: string) => {
    setEmbeddedBrowserUrl(url);
    setRightPanelOpen(true);
    setRightTab('browser');
  }, []);

  const contextPct =
    contextWindow > 0
      ? Math.min(100, Math.round((contextTokens / contextWindow) * 1000) / 10)
      : 0;

  return (
    <main className="main-canvas">
      {/* Top Bar with Context Usage, Right Panel Toggles, and Settings */}
      <header className="main-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            aria-label="Open navigation"
            title="Open navigation"
            onClick={onOpenSidebar}
          >
            <Menu size={18} />
          </button>

          <div className="app-topbar-brand">
            <span>Mythgram</span>
            <span className="version-block">v1</span>
          </div>

          {isMultiAgent && maTeam && (
            <div className="topbar-badge multi-agent-active-badge" title="Active multi-agent team">
              <Users size={12} />
              <span>
                {maTeam.name} · {maActiveAgentName}
              </span>
            </div>
          )}

          {todos.length > 0 && (
            <div
              className="topbar-badge"
              title="Active Session Todo Progress"
            >
              <ListTodo size={12} />
              <span>
                {todos.filter((t) => t.status === 'completed').length}/{todos.length} Todos
              </span>
            </div>
          )}
        </div>

        <div className="topbar-right">
          {!isMultiAgent && (
            <button
              type="button"
              className={`topbar-btn summary-agent-trigger memory-agent-trigger ${
                memoryAgentRunning ? 'is-streaming' : ''
              }`}
              onPointerEnter={preloadMemoryAgentModal}
              onFocus={preloadMemoryAgentModal}
              onClick={() => setMemoryModalOpen(true)}
              title="Open the Memory Agent dashboard and live memory-build stream"
              aria-haspopup="dialog"
              aria-expanded={memoryModalOpen}
            >
              <Brain size={13} />
              <span>Memory</span>
              {memoryAgentRunning ? (
                <span className="context-trigger-pct">LIVE</span>
              ) : !memoryAgentEnabled ? (
                <span className="context-trigger-pct">OFF</span>
              ) : null}
            </button>
          )}

          <button
            type="button"
            className={`topbar-btn summary-agent-trigger ${
              isSummaryStreaming ? 'is-streaming' : ''
            }`}
            onPointerEnter={preloadSummaryAgentModal}
            onFocus={preloadSummaryAgentModal}
            onClick={() => setSummaryModalOpen(true)}
            title="View Summary Agent runs, live streaming reasoning & pure summary output"
            aria-haspopup="dialog"
            aria-expanded={summaryModalOpen}
          >
            <Sparkles size={13} />
            <span>Summary Agent</span>
            {(contextRunsCount > 0 || isSummaryStreaming) && (
              <span className="context-trigger-pct">
                {isSummaryStreaming ? 'LIVE' : contextRunsCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className="topbar-btn context-trigger"
            onClick={() => setContextOpen(true)}
            title="Open context window dashboard"
            aria-haspopup="dialog"
            aria-expanded={contextOpen}
          >
            <Gauge size={13} />
            <span>Context</span>
            <span className="context-trigger-pct">{contextPct}%</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'computer' ? 'is-active' : ''
            }`}
            onClick={() => {
              if (rightPanelOpen && rightTab === 'computer') {
                setRightPanelOpen(false);
              } else {
                setRightPanelOpen(true);
                setRightTab('computer');
              }
            }}
          >
            <Monitor size={13} />
            <span>Computer</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'browser' ? 'is-active' : ''
            }`}
            onClick={() => {
              setRightPanelOpen(true);
              setRightTab('browser');
            }}
          >
            <Globe size={13} />
            <span>Browser</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'artifacts' ? 'is-active' : ''
            }`}
            onClick={() => {
              setRightPanelOpen(true);
              setRightTab('artifacts');
            }}
          >
            <Layers size={13} />
            <span>Artifact</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'subagents' ? 'is-active' : ''
            }`}
            onClick={() => {
              setRightPanelOpen(true);
              setRightTab('subagents');
            }}
          >
            <Bot size={13} />
            <span>Sub-Agent</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'slides' ? 'is-active' : ''
            }`}
            onClick={() => {
              setRightPanelOpen(true);
              setRightTab('slides');
            }}
          >
            <Presentation size={13} />
            <span>Slides</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'files' ? 'is-active' : ''
            }`}
            onClick={() => {
              setRightPanelOpen(true);
              setRightTab('files');
            }}
          >
            <FolderTree size={13} />
            <span>Files</span>
          </button>

          <button
            type="button"
            className={`topbar-btn panel-quick-btn ${
              rightPanelOpen && rightTab === 'terminal' ? 'is-active' : ''
            }`}
            onClick={() => {
              setRightPanelOpen(true);
              setRightTab('terminal');
            }}
          >
            <TerminalIcon size={13} />
            <span>Terminal</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setRightPanelOpen(!rightPanelOpen)}
            title="Toggle Right Panel"
          >
            <PanelRight size={15} />
          </button>

          <button
            type="button"
            className="topbar-btn"
            onClick={onOpenSettings}
          >
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      {/* Split Layout: Conversation Stream + Optional Right Panel */}
      <div className={`chat-split-layout ${isMultiAgent ? 'has-multi-agent' : ''}`}>
        {isMultiAgent && maTeam && (
          <Suspense
            fallback={<div className="multi-agent-rail-loading">Loading team...</div>}
          >
            <MultiAgentRail
              team={maTeam}
              activeAgentId={maActiveAgentId}
              onSelectAgent={setMaActiveAgentId}
            />
          </Suspense>
        )}
        <div className="chat-conversation-column">
          <div className="chat-messages-scroll">
            <div className="chat-messages-inner">
              {loadingReplay && (
                <div className="thinking-row">
                  <div className="spinner" />
                  <span>Loading chat session & replaying stream...</span>
                </div>
              )}

              {messages
                .filter((m) => m.role === 'user' || m.role === 'assistant')
                .map((msg) =>
                  msg.role === 'user' ? (
                    <UserMessageRow key={msg.id} msg={msg} />
                  ) : (
                    <AssistantMessageRow
                      key={msg.id}
                      msg={msg}
                      sessionId={sessionId}
                      activityByCallId={activityByCallId}
                      subAgentRuns={subAgentRuns}
                      pendingInteractions={pendingInteractions}
                      onInspect={handleInspect}
                      onOpenArtifactTab={handleOpenArtifactTab}
                      onOpenSubAgentTab={handleOpenSubAgentTab}
                      onOpenSlidesTab={handleOpenSlidesTab}
                      onOpenBrowserTab={handleOpenBrowserTab}
                      onSubmitInteractive={handleSubmitInteractive}
                    />
                  )
                )}

              {/* Also render any active running tool calls not yet attached to a completed assistant message */}
              {activities
                .filter(
                  (a) =>
                    !messages.some(
                      (m) => m.tool_calls && m.tool_calls.includes(a.tool_call_id)
                    )
                )
                .map((act) => (
                  <ToolInlineCall
                    key={act.id}
                    activity={act}
                    sessionId={sessionId}
                    subAgentRuns={subAgentRuns}
                    pendingInteractions={pendingInteractions}
                    onInspectInComputer={handleInspect}
                    onOpenArtifactTab={handleOpenArtifactTab}
                    onOpenSubAgentTab={handleOpenSubAgentTab}
                    onOpenSlidesTab={handleOpenSlidesTab}
                    onOpenBrowserTab={handleOpenBrowserTab}
                    onSubmitInteractive={handleSubmitInteractive}
                  />
                ))}

              {pausedContextLabel && (
                <div
                  className="context-paused-inline-banner"
                  onClick={() => setSummaryModalOpen(true)}
                  role="button"
                  tabIndex={0}
                >
                  <PauseCircle size={14} className="spin" />
                  <span>{pausedContextLabel}</span>
                  <span className="context-paused-inline-cta">View Live Stream →</span>
                </div>
              )}

              {(isRunning || isThinkingNetwork) && (
                <div className="thinking-row">
                  <div className="spinner" />
                  <span>
                    {pausedContextLabel
                      ? 'Agent paused — processing context compaction / sliding window...'
                      : 'Thinking...'}
                  </span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          {/* Prompt Dock at Bottom */}
          <div className="chat-prompt-dock">
            <div className="prompt-wrapper">
              <PromptBox
                prompt={prompt}
                onChangePrompt={setPrompt}
                onSubmit={handleSendPrompt}
                onAbort={handleAbort}
                isRunning={isRunning}
                workspace={sessionWorkspace}
                onOpenWorkspaceModal={onOpenWorkspaceModal}
                activeProvider={activeProvider}
                activeModel={activeModel}
                onOpenSettingsModal={onOpenSettings}
              />
            </div>
          </div>
        </div>

        {/* Right Side Panel (Computer, Browser, Artifact, Sub-Agent, Slides, Files, Terminal) */}
        {rightPanelOpen && (
          <div
            className="panel-overlay"
            aria-hidden="true"
            onClick={() => setRightPanelOpen(false)}
          />
        )}
        {rightPanelOpen && (
          <aside className="right-panel">
            <div className="right-panel-header">
              <div className="right-panel-tabs">
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'computer' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('computer')}
                >
                  <Monitor size={13} />
                  <span>Computer</span>
                </button>
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'browser' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('browser')}
                >
                  <Globe size={13} />
                  <span>Browser</span>
                </button>
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'artifacts' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('artifacts')}
                >
                  <Layers size={13} />
                  <span>Artifact</span>
                </button>
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'subagents' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('subagents')}
                >
                  <Bot size={13} />
                  <span>Sub-Agent</span>
                </button>
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'slides' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('slides')}
                >
                  <Presentation size={13} />
                  <span>Slides</span>
                </button>
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'files' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('files')}
                >
                  <FolderTree size={13} />
                  <span>Files</span>
                </button>
                <button
                  type="button"
                  className={`panel-tab-btn ${
                    rightTab === 'terminal' ? 'is-active' : ''
                  }`}
                  onClick={() => setRightTab('terminal')}
                >
                  <TerminalIcon size={13} />
                  <span>Terminal</span>
                </button>
              </div>

              <button
                type="button"
                className="icon-btn right-panel-close"
                aria-label="Close panel"
                title="Close panel"
                onClick={() => setRightPanelOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="right-panel-body">
              <Suspense fallback={<PanelFallback />}>
                {rightTab === 'computer' && (
                  <ComputerTab
                    activities={activities}
                    selectedActivityId={selectedActivityId}
                    onSelectActivity={setSelectedActivityId}
                  />
                )}
                {rightTab === 'browser' && (
                  <BrowserTab embeddedUrl={embeddedBrowserUrl} />
                )}
                {rightTab === 'artifacts' && (
                  <ArtifactTab
                    selectedArtifactId={selectedArtifactId}
                    onSelectArtifactId={setSelectedArtifactId}
                  />
                )}
                {rightTab === 'subagents' && (
                  <SubAgentTab
                    runs={subAgentRuns}
                    selectedRunId={selectedSubAgentRunId}
                    onSelectRunId={setSelectedSubAgentRunId}
                  />
                )}
                {rightTab === 'slides' && (
                  <SlidesTab
                    sessionId={sessionId}
                    selectedProjectId={selectedSlideProjectId}
                    onSelectProjectId={setSelectedSlideProjectId}
                  />
                )}
                {rightTab === 'files' && (
                  <FilesTab workspace={sessionWorkspace} />
                )}
                {rightTab === 'terminal' && (
                  <TerminalTab workspace={sessionWorkspace} />
                )}
              </Suspense>
            </div>
          </aside>
        )}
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

      {summaryModalOpen && (
        <Suspense fallback={null}>
          <SummaryAgentModal
            sessionId={sessionId}
            targetId={isMultiAgent ? maActiveStreamId || undefined : undefined}
            isOpen={summaryModalOpen}
            onClose={() => setSummaryModalOpen(false)}
            onOpenContextSettings={onOpenSettings}
          />
        </Suspense>
      )}

      {!isMultiAgent && memoryModalOpen && (
        <Suspense fallback={null}>
          <MemoryAgentModal
            sessionId={sessionId}
            isOpen={memoryModalOpen}
            onClose={() => setMemoryModalOpen(false)}
            onOpenSettings={onOpenSettings}
          />
        </Suspense>
      )}
    </main>
  );
};
