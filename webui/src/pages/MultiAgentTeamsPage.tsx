import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Menu,
  Settings,
  Plus,
  MoreVertical,
  MessageSquare,
  Pencil,
  Trash2,
  Power,
  Users,
  Network,
  Check,
  Loader2,
} from 'lucide-react';
import { AgentLogo, AgentStatusDot } from './multi-agent/AgentLogo';
import { TeamEditor, emptyAgent } from './multi-agent/TeamEditor';
import type { TeamDraft, TeamDraftAgent } from './multi-agent/TeamEditor';
import { TeamChatView } from './multi-agent/TeamChatView';
import {
  DEFAULT_LOGO,
  statusLabel,
  type Team,
  type TeamAgent,
  type ToolOption,
} from './multi-agent/types';

interface MultiAgentTeamsPageProps {
  onOpenSettings: () => void;
  onOpenSidebar: () => void;
}

interface TeamCardMenuProps {
  team: Team;
  onOpenChat: () => void;
  onEdit: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
}

const TeamCardMenu: React.FC<TeamCardMenuProps> = ({
  team,
  onOpenChat,
  onEdit,
  onToggleActive,
  onDelete,
}) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="ma-card-menu" ref={ref}>
      <button
        type="button"
        className="icon-btn ma-card-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        title="More actions"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <MoreVertical size={15} />
      </button>
      {open && (
        <div className="ma-card-menu-popover" role="menu" onClick={(e) => e.stopPropagation()}>
          <button type="button" role="menuitem" onClick={() => (setOpen(false), onOpenChat())}>
            <MessageSquare size={13} />
            Open Chat
          </button>
          <button type="button" role="menuitem" onClick={() => (setOpen(false), onEdit())}>
            <Pencil size={13} />
            Edit Team
          </button>
          <button type="button" role="menuitem" onClick={() => (setOpen(false), onToggleActive())}>
            <Power size={13} />
            {team.is_active ? 'Deactivate Team' : 'Set Active Team'}
          </button>
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            onClick={() => (setOpen(false), onDelete())}
          >
            <Trash2 size={13} />
            Delete Team
          </button>
        </div>
      )}
    </div>
  );
};

function teamToDraft(team: Team, allTools: ToolOption[]): TeamDraft {
  const toDraftAgent = (agent: TeamAgent): TeamDraftAgent => ({
    id: agent.id,
    role: agent.role,
    name: agent.name,
    description: agent.description,
    systemPrompt: agent.system_prompt,
    tools: agent.tools.length > 0 ? [...agent.tools] : allTools.map((t) => t.name),
    logoPreview: agent.logo || DEFAULT_LOGO,
    useDefaultLogo: !agent.logo || agent.logo === DEFAULT_LOGO,
  });

  return {
    id: team.id,
    name: team.name,
    description: team.description,
    agentToAgent: team.agent_to_agent,
    logoPreview: team.logo || DEFAULT_LOGO,
    useDefaultLogo: !team.logo || team.logo === DEFAULT_LOGO,
    leader: team.leader
      ? toDraftAgent(team.leader)
      : emptyAgent('leader', allTools.map((t) => t.name)),
    members: team.members.map(toDraftAgent),
  };
}

export const MultiAgentTeamsPage: React.FC<MultiAgentTeamsPageProps> = ({
  onOpenSettings,
  onOpenSidebar,
}) => {
  const [teams, setTeams] = useState<Team[]>([]);
  const [allTools, setAllTools] = useState<ToolOption[]>([]);
  const [agentToAgentEnabled, setAgentToAgentEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [chatTeamId, setChatTeamId] = useState<string | null>(null);
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());

  const loadTeams = useCallback(async () => {
    try {
      const res = await fetch('/api/multi-agent/teams');
      const data = await res.json();
      if (Array.isArray(data.teams)) setTeams(data.teams);
      if (Array.isArray(data.tools)) setAllTools(data.tools);
      setAgentToAgentEnabled(Boolean(data.agentToAgentEnabled));
      setRunningIds(new Set(data.runningAgentIds || []));
    } catch {
      setError('Could not load teams.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTeams();
    const interval = window.setInterval(() => void loadTeams(), 6000);
    return () => window.clearInterval(interval);
  }, [loadTeams]);

  const flashStatus = (msg: string) => {
    setStatus(msg);
    setTimeout(() => setStatus(''), 3500);
  };

  const chatTeam = teamOf(teams, chatTeamId);

  const startCreate = () => {
    const toolNames = allTools.map((t) => t.name);
    setDraft({
      name: '',
      description: '',
      agentToAgent: false,
      logoPreview: DEFAULT_LOGO,
      useDefaultLogo: true,
      leader: emptyAgent('leader', toolNames),
      members: [],
    });
    setError('');
    setStatus('');
  };

  const startEdit = (team: Team) => {
    setDraft(teamToDraft(team, allTools));
    setError('');
  };

  const handleSave = async () => {
    if (!draft || busy) return;
    setError('');

    // Validation
    if (!draft.name.trim()) return setError('Team name is required.');
    if (!draft.leader.name.trim()) return setError('Team leader name is required.');
    if (!draft.leader.systemPrompt.trim())
      return setError('Team leader system prompt is required.');

    setBusy(true);
    try {
      if (!draft.id) {
        // Create team + leader + members in one call.
        const res = await fetch('/api/multi-agent/teams', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: draft.name,
            description: draft.description,
            agentToAgent: draft.agentToAgent,
            logoDataUrl: draft.logoDataUrl,
            leader: {
              name: draft.leader.name,
              description: draft.leader.description,
              systemPrompt: draft.leader.systemPrompt,
              tools: draft.leader.tools,
              logoDataUrl: draft.leader.logoDataUrl,
            },
            members: draft.members
              .filter((m) => m.name.trim() && m.systemPrompt.trim())
              .map((m) => ({
                name: m.name,
                description: m.description,
                systemPrompt: m.systemPrompt,
                tools: m.tools,
                logoDataUrl: m.logoDataUrl,
              })),
          }),
        });
        const data = await res.json();
        if (!data.ok) {
          setError(data.error || 'Failed to create team.');
          return;
        }
      } else {
        // Update team, then sync agents (update existing, create new).
        const teamRes = await fetch(`/api/multi-agent/teams/${draft.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: draft.name,
            description: draft.description,
            agentToAgent: draft.agentToAgent,
            logoDataUrl: draft.logoDataUrl,
            useDefaultLogo: draft.useDefaultLogo && !draft.logoDataUrl,
          }),
        });
        const teamData = await teamRes.json();
        if (!teamData.ok) {
          setError(teamData.error || 'Failed to update team.');
          return;
        }

        const saveAgent = async (agent: TeamDraftAgent) => {
          const payload = {
            name: agent.name,
            description: agent.description,
            systemPrompt: agent.systemPrompt,
            tools: agent.tools,
            logoDataUrl: agent.logoDataUrl,
            useDefaultLogo: agent.useDefaultLogo && !agent.logoDataUrl,
          };
          if (agent.id) {
            await fetch(`/api/multi-agent/members/${agent.id}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
          } else {
            await fetch(`/api/multi-agent/teams/${draft.id}/members`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...payload, role: agent.role }),
            });
          }
        };

        await saveAgent(draft.leader);
        for (const m of draft.members) {
          if (!m.name.trim() || !m.systemPrompt.trim()) continue;
          await saveAgent(m);
        }
      }

      setDraft(null);
      await loadTeams();
      flashStatus(draft.id ? 'Team updated.' : 'Team created.');
    } catch (err: any) {
      setError(err?.message || 'Error saving team.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (team: Team) => {
    await fetch(
      `/api/multi-agent/teams/${team.id}/${team.is_active ? 'deactivate' : 'activate'}`,
      { method: 'POST' }
    );
    await loadTeams();
    flashStatus(team.is_active ? 'Team deactivated.' : 'Team set active.');
  };

  const handleDelete = async (team: Team) => {
    if (!window.confirm(`Delete team "${team.name}"? This removes its leader and members.`)) {
      return;
    }
    await fetch(`/api/multi-agent/teams/${team.id}`, { method: 'DELETE' });
    if (chatTeamId === team.id) setChatTeamId(null);
    await loadTeams();
    flashStatus('Team deleted.');
  };

  if (chatTeam) {
    return (
      <main className="main-canvas">
        <TeamChatView team={chatTeam} onBack={() => setChatTeamId(null)} />
      </main>
    );
  }

  return (
    <main className="main-canvas">
      <header className="main-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            onClick={onOpenSidebar}
            title="Open navigation"
          >
            <Menu size={18} />
          </button>
          <div className="app-topbar-brand">
            <Users size={15} />
            <span>Multi-Agent Teams</span>
            <span className="version-block">{teams.length} teams</span>
          </div>
        </div>
        <div className="topbar-right">
          <button
            type="button"
            className="btn-primary inline-center"
            style={{ padding: '5px 11px', fontSize: 12 }}
            onClick={startCreate}
          >
            <Plus size={13} />
            Create Team
          </button>
          <button type="button" className="topbar-btn" onClick={onOpenSettings}>
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <div className="ma-page-scroll">
        <div className="ma-page-inner">
          {status && <div className="ma-status-banner">{status}</div>}

          <div className="ma-page-intro">
            <div>
              <h2>Your multi-agent teams</h2>
              <p>
                Build teams with a Team Leader and unlimited members. Leaders delegate work to
                members, members report completion back, and every agent runs on your active LLM
                with the full toolset.
              </p>
            </div>
            <div className={`ma-a2a-pill ${agentToAgentEnabled ? 'is-on' : ''}`}>
              <Network size={13} />
              Agent-to-Agent: {agentToAgentEnabled ? 'Enabled' : 'Off'}
            </div>
          </div>

          {loading ? (
            <div className="ma-team-grid">
              {[0, 1, 2].map((i) => (
                <div key={i} className="ma-team-card ma-card-skeleton">
                  <div className="ma-card-skeleton-head">
                    <span className="skeleton" style={{ width: 44, height: 44, borderRadius: 12 }} />
                    <div style={{ flex: 1 }}>
                      <span className="skeleton" style={{ width: '55%', height: 12 }} />
                      <span
                        className="skeleton"
                        style={{ width: '80%', height: 10, marginTop: 8 }}
                      />
                    </div>
                  </div>
                  <span className="skeleton" style={{ width: '100%', height: 28, marginTop: 14 }} />
                </div>
              ))}
            </div>
          ) : teams.length === 0 ? (
            <div className="ma-empty-teams">
              <div className="ma-empty-teams-icon">
                <Users size={28} />
              </div>
              <h3>No multi-agent teams yet</h3>
              <p>
                Create your first team: add a leader with a name, description, and system prompt,
                then add as many specialized members as you need.
              </p>
              <button type="button" className="btn-primary inline-center" onClick={startCreate}>
                <Plus size={13} />
                Create Your First Team
              </button>
            </div>
          ) : (
            <div className="ma-team-grid">
              {teams.map((team) => {
                const allAgents = [team.leader, ...team.members].filter(Boolean) as TeamAgent[];
                const working = allAgents.filter(
                  (a) => a.status === 'working' || runningIds.has(a.id)
                ).length;
                return (
                  <div
                    key={team.id}
                    className={`ma-team-card ma-fade-in ${team.is_active ? 'is-active' : ''}`}
                    onClick={() => setChatTeamId(team.id)}
                  >
                    <div className="ma-card-head">
                      <AgentLogo src={team.logo} size={44} radius={12} ring />
                      <div className="ma-card-title">
                        <div className="ma-card-name-row">
                          <span className="ma-card-name">{team.name}</span>
                          {team.is_active && (
                            <span className="ma-active-pill">
                              <Check size={10} /> Active
                            </span>
                          )}
                        </div>
                        <div className="ma-card-desc">{team.description || 'No description'}</div>
                      </div>
                      <TeamCardMenu
                        team={team}
                        onOpenChat={() => setChatTeamId(team.id)}
                        onEdit={() => startEdit(team)}
                        onToggleActive={() => void handleToggleActive(team)}
                        onDelete={() => void handleDelete(team)}
                      />
                    </div>

                    <div className="ma-card-roster">
                      {team.leader && (
                        <div className="ma-roster-row is-leader">
                          <AgentLogo src={team.leader.logo} size={22} radius={6} />
                          <span className="ma-roster-name">{team.leader.name}</span>
                          <span className="ma-role-tag">Leader</span>
                          <AgentStatusDot
                            status={runningIds.has(team.leader.id) ? 'working' : team.leader.status}
                          />
                        </div>
                      )}
                      {team.members.slice(0, 4).map((m) => (
                        <div key={m.id} className="ma-roster-row">
                          <AgentLogo src={m.logo} size={20} radius={6} />
                          <span className="ma-roster-name">{m.name}</span>
                          <AgentStatusDot
                            status={runningIds.has(m.id) ? 'working' : m.status}
                          />
                          <span className="ma-roster-status">
                            {statusLabel(runningIds.has(m.id) ? 'working' : m.status)}
                          </span>
                        </div>
                      ))}
                      {team.members.length > 4 && (
                        <div className="ma-roster-more">+{team.members.length - 4} more members</div>
                      )}
                      {team.members.length === 0 && (
                        <div className="ma-empty-hint">No members yet — edit to add some.</div>
                      )}
                    </div>

                    <div className="ma-card-footer">
                      <span className="ma-card-meta">
                        {team.members.length} member{team.members.length === 1 ? '' : 's'}
                        {working > 0 && (
                          <span className="ma-working-pill">
                            <Loader2 size={10} className="spin" /> {working} working
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        className="btn-secondary inline-center ma-open-chat-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setChatTeamId(team.id);
                        }}
                      >
                        <MessageSquare size={12} />
                        Open Chat
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {draft && (
        <TeamEditor
          draft={draft}
          allTools={allTools}
          busy={busy}
          error={error}
          onChange={setDraft}
          onClose={() => setDraft(null)}
          onSave={() => void handleSave()}
        />
      )}
    </main>
  );
};

function teamOf(teams: Team[], id: string | null): Team | undefined {
  if (!id) return undefined;
  return teams.find((t) => t.id === id);
}