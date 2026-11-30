import React, { useState, useEffect, useCallback } from 'react';
import {
  Crown,
  UserRound,
  Radio,
  Users,
  ArrowLeft,
  RefreshCw,
} from 'lucide-react';
import { ChatPage } from './ChatPage';
import {
  DEFAULT_MULTI_AGENT_LOGO,
  fetchMultiAgentTeam,
  type AgentStatus,
  type MultiAgentConversation,
  type MultiAgentTeamView,
} from '../lib/multiAgentApi';

interface MultiAgentChatPageProps {
  teamId: string;
  initialAgentId?: string;
  workspace: string;
  activeProvider: string;
  activeModel: string;
  onOpenSettings: () => void;
  onOpenWorkspaceModal: () => void;
  onOpenSidebar: () => void;
  onSessionsChanged: (force?: boolean) => void;
  onBackToTeams: () => void;
  /** Called when the user switches to another agent (updates the URL). */
  onSelectAgent: (agentId: string) => void;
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

const AgentRow: React.FC<{
  agent: AgentView;
  active: boolean;
  onClick: () => void;
}> = ({ agent, active, onClick }) => (
  <button
    type="button"
    className={`ma-rail-card ${active ? 'is-active' : ''}`}
    onClick={onClick}
  >
    <span className="ma-rail-avatar-wrap">
      <img
        className="ma-rail-avatar"
        src={agent.logo || DEFAULT_MULTI_AGENT_LOGO}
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
        {agent.role === 'leader' ? 'Leader' : 'Member'} ·{' '}
        {STATUS_LABEL[agent.status.status]}
        {agent.status.queued_messages > 0
          ? ` · ${agent.status.queued_messages} queued`
          : ''}
      </span>
      <span className="ma-rail-desc">{agent.description}</span>
    </span>
  </button>
);

const ConversationCard: React.FC<{ conv: MultiAgentConversation }> = ({ conv }) => {
  const label =
    conv.kind === 'task'
      ? 'Task'
      : conv.kind === 'report'
      ? 'Report'
      : conv.kind === 'peer'
      ? 'Peer'
      : 'Message';
  return (
    <div className="ma-sys-row">
      <div className={`ma-sys-bubble kind-${conv.kind}`}>
        <div className="ma-sys-head">
          <span className="ma-sys-from">{conv.from_agent_name}</span>
          <span className="ma-sys-arrow">→</span>
          <span className="ma-sys-to">{conv.to_agent_name}</span>
          <span className={`ma-sys-kind kind-${conv.kind}`}>{label}</span>
        </div>
        <div className="ma-sys-content">{conv.content}</div>
      </div>
    </div>
  );
};

/**
 * Team chat: the standard main-agent ChatPage for the selected leader/member, with a side
 * panel listing the whole team (and a live team activity feed).
 */
export const MultiAgentChatPage: React.FC<MultiAgentChatPageProps> = ({
  teamId,
  initialAgentId,
  workspace,
  activeProvider,
  activeModel,
  onOpenSettings,
  onOpenWorkspaceModal,
  onOpenSidebar,
  onSessionsChanged,
  onBackToTeams,
  onSelectAgent,
}) => {
  const [view, setView] = useState<MultiAgentTeamView | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(initialAgentId || '');
  const [showFeed, setShowFeed] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);

  const loadView = useCallback(async () => {
    const v = await fetchMultiAgentTeam(teamId);
    if (v) setView(v);
  }, [teamId]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const v = await fetchMultiAgentTeam(teamId);
      if (!cancelled && v) setView(v);
    };
    run();
    const interval = window.setInterval(run, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [teamId]);

  useEffect(() => {
    if (!selectedAgentId && view) setSelectedAgentId(view.leader.agent_id);
  }, [view, selectedAgentId]);

  const selectedAgent: AgentView | null =
    view?.agents.find((a) => a.agent_id === selectedAgentId) || view?.leader || null;
  const threadId = selectedAgent?.thread?.id;

  const handleSelect = (agentId: string) => {
    setSelectedAgentId(agentId);
    onSelectAgent(agentId);
  };

  if (!view || !selectedAgent) {
    return (
      <main className="main-canvas">
        <div className="ma-chat-loading">
          <div className="spinner" />
          <span>Loading team…</span>
        </div>
      </main>
    );
  }

  const sidePanel = (
    <aside className={`ma-agent-rail ma-side-panel ${railCollapsed ? 'is-collapsed' : ''}`}>
      <div className="ma-side-head">
        <button
          type="button"
          className="ma-side-back"
          onClick={onBackToTeams}
          title="Back to teams"
        >
          <ArrowLeft size={14} />
        </button>
        <div className="ma-side-team">
          <span className="ma-side-team-name">{view.team.name}</span>
          <span className="ma-side-team-sub">{view.members.length + 1} agents</span>
        </div>
        <button
          type="button"
          className="icon-btn ma-side-refresh"
          onClick={() => void loadView()}
          title="Refresh team status"
        >
          <RefreshCw size={13} />
        </button>
      </div>

      <div className="ma-side-scroll">
        <div className="ma-agent-rail-label">
          <Crown size={12} /> Leader
        </div>
        <AgentRow
          agent={view.leader}
          active={selectedAgent.agent_id === view.leader.agent_id}
          onClick={() => handleSelect(view.leader.agent_id)}
        />

        <div className="ma-agent-rail-label">
          <UserRound size={12} /> Members ({view.members.length})
        </div>
        {view.members.length === 0 && (
          <div className="ma-side-empty">No members yet.</div>
        )}
        {view.members.map((m) => (
          <AgentRow
            key={m.agent_id}
            agent={m}
            active={selectedAgent.agent_id === m.agent_id}
            onClick={() => handleSelect(m.agent_id)}
          />
        ))}

        <button
          type="button"
          className={`ma-side-feed-toggle ${showFeed ? 'is-active' : ''}`}
          onClick={() => setShowFeed((v) => !v)}
        >
          <Radio size={12} />
          <span>Team activity</span>
          <span className="ma-side-feed-count">{view.conversations.length}</span>
        </button>

        {showFeed && (
          <div className="ma-side-feed">
            {view.conversations.length === 0 && (
              <div className="ma-side-empty">No agent-to-agent messages yet.</div>
            )}
            {[...view.conversations].reverse().map((c) => (
              <ConversationCard key={c.id} conv={c} />
            ))}
          </div>
        )}
      </div>

      <button
        type="button"
        className="ma-side-collapse"
        onClick={() => setRailCollapsed((v) => !v)}
        title={railCollapsed ? 'Expand team panel' : 'Collapse team panel'}
      >
        <Users size={12} />
        {!railCollapsed && <span>Hide team panel</span>}
      </button>
    </aside>
  );

  return (
    <ChatPage
      key={threadId || selectedAgent.agent_id}
      sessionId={threadId || ''}
      workspace={workspace}
      activeProvider={activeProvider}
      activeModel={activeModel}
      onOpenSettings={onOpenSettings}
      onOpenWorkspaceModal={onOpenWorkspaceModal}
      onOpenSidebar={onOpenSidebar}
      onSessionsChanged={onSessionsChanged}
      sidePanel={sidePanel}
      teamMode
    />
  );
};

