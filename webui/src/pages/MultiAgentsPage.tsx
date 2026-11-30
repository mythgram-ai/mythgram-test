import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Users,
  Plus,
  MoreVertical,
  Pencil,
  Trash2,
  Power,
  MessageSquare,
  Settings,
  Menu,
  X,
  Crown,
  Upload,
  Save,
} from 'lucide-react';
import {
  DEFAULT_AGENT_LOGO,
  readFileAsDataUrl,
  MultiAgentTeamView,
} from '../lib/multiAgents';

interface MultiAgentsPageProps {
  onOpenSettings: () => void;
  onOpenSidebar: () => void;
  onOpenSession: (sessionId: string) => void;
}

interface MemberDraft {
  id?: string;
  name: string;
  description: string;
  systemPrompt: string;
  logoPreview: string;
  logoDataUrl?: string;
  useDefaultLogo: boolean;
}

interface TeamDraft {
  id?: string;
  name: string;
  description: string;
  logoPreview: string;
  logoDataUrl?: string;
  useDefaultLogo: boolean;
  leader: {
    name: string;
    description: string;
    systemPrompt: string;
    logoPreview: string;
    logoDataUrl?: string;
    useDefaultLogo: boolean;
  };
  members: MemberDraft[];
}

const MAX_LOGO_BYTES = 4 * 1024 * 1024;

const AgentAvatar: React.FC<{ src?: string; size?: number }> = ({ src, size = 44 }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className="ma-avatar" style={{ width: size, height: size }}>
      <img
        src={failed || !src ? DEFAULT_AGENT_LOGO : src}
        alt=""
        onError={() => setFailed(true)}
      />
    </span>
  );
};

const LogoPicker: React.FC<{
  preview: string;
  onChange: (dataUrl: string | null) => void;
  size?: number;
}> = ({ preview, onChange, size = 52 }) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState('');

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Choose a PNG, JPEG, WEBP, GIF, or SVG image.');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError('Logo is too large (max 4 MB).');
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setError('');
      onChange(dataUrl);
    } catch (err: any) {
      setError(err?.message || 'Could not read image.');
    }
  };

  return (
    <div className="ma-logo-picker">
      <AgentAvatar src={preview} size={size} />
      <div className="ma-logo-actions">
        <button
          type="button"
          className="btn-secondary ma-logo-btn"
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={12} />
          <span>Upload logo</span>
        </button>
        {preview !== DEFAULT_AGENT_LOGO && (
          <button
            type="button"
            className="ma-link-btn"
            onClick={() => onChange(null)}
          >
            Reset
          </button>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={handleFile}
        />
      </div>
      {error && <div className="ma-field-error">{error}</div>}
    </div>
  );
};

function emptyTeamDraft(): TeamDraft {
  return {
    name: '',
    description: '',
    logoPreview: DEFAULT_AGENT_LOGO,
    useDefaultLogo: true,
    leader: {
      name: '',
      description: '',
      systemPrompt: '',
      logoPreview: DEFAULT_AGENT_LOGO,
      useDefaultLogo: true,
    },
    members: [],
  };
}

function teamToDraft(team: MultiAgentTeamView): TeamDraft {
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    logoPreview: team.logo || DEFAULT_AGENT_LOGO,
    useDefaultLogo: !team.logo,
    leader: {
      name: team.leader.name,
      description: team.leader.description,
      systemPrompt: team.leader.system_prompt,
      logoPreview: team.leader.logo || DEFAULT_AGENT_LOGO,
      useDefaultLogo: !team.leader.logo,
    },
    members: team.members.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      systemPrompt: m.system_prompt,
      logoPreview: m.logo || DEFAULT_AGENT_LOGO,
      useDefaultLogo: !m.logo,
    })),
  };
}

export const MultiAgentsPage: React.FC<MultiAgentsPageProps> = ({
  onOpenSettings,
  onOpenSidebar,
  onOpenSession,
}) => {
  const [teams, setTeams] = useState<MultiAgentTeamView[]>([]);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  const loadTeams = useCallback(async () => {
    try {
      const res = await fetch('/api/multi-agent/teams');
      const data = await res.json();
      if (Array.isArray(data.teams)) setTeams(data.teams);
      setActiveTeamId(data.activeTeamId || null);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  useEffect(() => {
    const onClick = () => setOpenMenuId(null);
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  const updateDraft = (patch: Partial<TeamDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const updateLeader = (patch: Partial<TeamDraft['leader']>) => {
    setDraft((prev) =>
      prev ? { ...prev, leader: { ...prev.leader, ...patch } } : prev
    );
  };

  const updateMember = (idx: number, patch: Partial<MemberDraft>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        members: prev.members.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
      };
    });
  };

  const addMember = () => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            members: [
              ...prev.members,
              {
                name: '',
                description: '',
                systemPrompt: '',
                logoPreview: DEFAULT_AGENT_LOGO,
                useDefaultLogo: true,
              },
            ],
          }
        : prev
    );
  };

  const removeMember = (idx: number) => {
    setDraft((prev) =>
      prev
        ? { ...prev, members: prev.members.filter((_, i) => i !== idx) }
        : prev
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const payload = {
        name: draft.name,
        description: draft.description,
        logoDataUrl: draft.logoDataUrl,
        useDefaultLogo: draft.useDefaultLogo && !draft.logoDataUrl,
        leader: {
          name: draft.leader.name,
          description: draft.leader.description,
          systemPrompt: draft.leader.systemPrompt,
          logoDataUrl: draft.leader.logoDataUrl,
          useDefaultLogo: draft.leader.useDefaultLogo && !draft.leader.logoDataUrl,
        },
        members: draft.members.map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          systemPrompt: m.systemPrompt,
          logoDataUrl: m.logoDataUrl,
          useDefaultLogo: m.useDefaultLogo && !m.logoDataUrl,
        })),
      };
      const res = await fetch(
        draft.id
          ? `/api/multi-agent/teams/${encodeURIComponent(draft.id)}`
          : '/api/multi-agent/teams',
        {
          method: draft.id ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json();
      if (!data.ok) {
        setErrorMessage(data.error || 'Failed to save multi-agent team.');
        return;
      }
      if (Array.isArray(data.teams)) setTeams(data.teams);
      setActiveTeamId(data.activeTeamId || null);
      setDraft(null);
      setStatusMessage('Multi-agent team saved.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to save multi-agent team.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (team: MultiAgentTeamView) => {
    if (!window.confirm(`Delete multi-agent team "${team.name}"?`)) return;
    const res = await fetch(`/api/multi-agent/teams/${encodeURIComponent(team.id)}`, {
      method: 'DELETE',
    });
    const data = await res.json();
    if (data.ok && Array.isArray(data.teams)) {
      setTeams(data.teams);
      setActiveTeamId(data.activeTeamId || null);
    }
  };

  const handleActivate = async (team: MultiAgentTeamView) => {
    const isActive = activeTeamId === team.id;
    const res = await fetch(
      isActive
        ? '/api/multi-agent/teams/deactivate'
        : `/api/multi-agent/teams/${encodeURIComponent(team.id)}/activate`,
      { method: 'POST' }
    );
    const data = await res.json();
    if (data.ok && Array.isArray(data.teams)) {
      setTeams(data.teams);
      setActiveTeamId(data.activeTeamId || null);
    }
  };

  const handleOpenChat = async (team: MultiAgentTeamView) => {
    try {
      const res = await fetch(
        `/api/multi-agent/teams/${encodeURIComponent(team.id)}/chat`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      );
      const data = await res.json();
      if (!data.ok || !data.sessionId) {
        setStatusMessage(data.error || 'Could not open chat.');
        return;
      }
      onOpenSession(data.sessionId);
    } catch (err: any) {
      setStatusMessage(err?.message || 'Could not open chat.');
    }
  };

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
            <span>Multi-Agents</span>
            <span className="version-block">{teams.length} teams</span>
          </div>
        </div>
        <div className="topbar-right">
          <button
            type="button"
            className="btn-primary inline-center"
            style={{ padding: '5px 11px', fontSize: 12 }}
            onClick={() => {
              setDraft(emptyTeamDraft());
              setErrorMessage('');
              setStatusMessage('');
            }}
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

      <div className="ma-page-body">
        {statusMessage && <div className="ma-status">{statusMessage}</div>}

        {teams.length === 0 ? (
          <div className="ma-empty">
            <Users size={34} />
            <h3>No multi-agent teams yet</h3>
            <p>
              Create a team with a leader and as many members as you need. Every
              agent gets the full Mythgram toolset, its own context, and a chat
              stream.
            </p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => setDraft(emptyTeamDraft())}
            >
              <Plus size={14} />
              Create your first team
            </button>
          </div>
        ) : (
          <div className="ma-grid">
            {teams.map((team) => (
              <article className="ma-card" key={team.id}>
                <div className="ma-card-top">
                  <AgentAvatar src={team.logo} size={46} />
                  <div className="ma-card-title">
                    <div className="ma-card-name-row">
                      <h3>{team.name}</h3>
                      {activeTeamId === team.id && (
                        <span className="ma-active-badge">Active</span>
                      )}
                    </div>
                    <p>{team.description || 'No description provided.'}</p>
                  </div>
                  <div className="ma-menu-wrap">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Team options"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenuId((prev) => (prev === team.id ? null : team.id));
                      }}
                    >
                      <MoreVertical size={16} />
                    </button>
                    {openMenuId === team.id && (
                      <div
                        className="ma-menu"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuId(null);
                            setDraft(teamToDraft(team));
                          }}
                        >
                          <Pencil size={13} /> Edit team
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuId(null);
                            void handleActivate(team);
                          }}
                        >
                          <Power size={13} />
                          {activeTeamId === team.id ? 'Deactivate' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          className="is-danger"
                          onClick={() => {
                            setOpenMenuId(null);
                            void handleDelete(team);
                          }}
                        >
                          <Trash2 size={13} /> Delete team
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="ma-card-leader">
                  <Crown size={12} />
                  <span>Leader:</span>
                  <strong>{team.leader.name}</strong>
                </div>
                <div className="ma-card-members">
                  <Users size={12} />
                  <span>{team.members.length} team members</span>
                </div>

                <div className="ma-card-footer">
                  <button
                    type="button"
                    className="btn-primary ma-open-chat"
                    onClick={() => void handleOpenChat(team)}
                  >
                    <MessageSquare size={13} />
                    Open Chat
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {draft && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <form className="ma-modal" onSubmit={handleSave}>
            <div className="ma-modal-head">
              <div>
                <h2>{draft.id ? 'Edit Multi-Agent Team' : 'Create Multi-Agent Team'}</h2>
                <p>Give the team a leader and add as many members as you need.</p>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setDraft(null)}
                aria-label="Close"
              >
                <X size={17} />
              </button>
            </div>

            <div className="ma-modal-body">
              {errorMessage && <div className="ma-field-error">{errorMessage}</div>}

              <section className="ma-form-section">
                <h4>Team</h4>
                <LogoPicker
                  preview={draft.logoPreview}
                  onChange={(dataUrl) =>
                    updateDraft({
                      logoDataUrl: dataUrl || undefined,
                      logoPreview: dataUrl || DEFAULT_AGENT_LOGO,
                      useDefaultLogo: !dataUrl,
                    })
                  }
                />
                <label className="field-label">Team name</label>
                <input
                  className="input-field"
                  value={draft.name}
                  onChange={(e) => updateDraft({ name: e.target.value })}
                  placeholder="e.g. Product Engineering Team"
                  required
                />
                <label className="field-label">Team description</label>
                <textarea
                  className="input-field ma-textarea"
                  value={draft.description}
                  onChange={(e) => updateDraft({ description: e.target.value })}
                  placeholder="What this team is responsible for"
                  rows={2}
                  required
                />
              </section>

              <section className="ma-form-section">
                <h4>
                  <Crown size={13} /> Team Leader
                </h4>
                <LogoPicker
                  preview={draft.leader.logoPreview}
                  onChange={(dataUrl) =>
                    updateLeader({
                      logoDataUrl: dataUrl || undefined,
                      logoPreview: dataUrl || DEFAULT_AGENT_LOGO,
                      useDefaultLogo: !dataUrl,
                    })
                  }
                />
                <label className="field-label">Leader name</label>
                <input
                  className="input-field"
                  value={draft.leader.name}
                  onChange={(e) => updateLeader({ name: e.target.value })}
                  placeholder="e.g. Atlas"
                  required
                />
                <label className="field-label">Leader description</label>
                <input
                  className="input-field"
                  value={draft.leader.description}
                  onChange={(e) => updateLeader({ description: e.target.value })}
                  placeholder="Short description of the leader"
                  required
                />
                <label className="field-label">Leader system prompt</label>
                <textarea
                  className="input-field ma-textarea"
                  value={draft.leader.systemPrompt}
                  onChange={(e) => updateLeader({ systemPrompt: e.target.value })}
                  placeholder="You are the team leader. Break down the user's goal and coordinate the team..."
                  rows={4}
                  required
                />
              </section>

              <section className="ma-form-section">
                <div className="ma-members-head">
                  <h4>
                    <Users size={13} /> Team Members ({draft.members.length})
                  </h4>
                  <button type="button" className="btn-secondary" onClick={addMember}>
                    <Plus size={13} />
                    Add Team Member
                  </button>
                </div>

                {draft.members.length === 0 && (
                  <p className="ma-muted">
                    No members yet. Click "Add Team Member" to create one.
                  </p>
                )}

                {draft.members.map((member, idx) => (
                  <div className="ma-member-editor" key={member.id || idx}>
                    <div className="ma-member-editor-head">
                      <strong>Member {idx + 1}</strong>
                      <button
                        type="button"
                        className="ma-link-btn is-danger"
                        onClick={() => removeMember(idx)}
                      >
                        <Trash2 size={12} /> Remove
                      </button>
                    </div>
                    <LogoPicker
                      preview={member.logoPreview}
                      size={40}
                      onChange={(dataUrl) =>
                        updateMember(idx, {
                          logoDataUrl: dataUrl || undefined,
                          logoPreview: dataUrl || DEFAULT_AGENT_LOGO,
                          useDefaultLogo: !dataUrl,
                        })
                      }
                    />
                    <label className="field-label">Member name</label>
                    <input
                      className="input-field"
                      value={member.name}
                      onChange={(e) => updateMember(idx, { name: e.target.value })}
                      placeholder="e.g. Nova"
                      required
                    />
                    <label className="field-label">Member description</label>
                    <input
                      className="input-field"
                      value={member.description}
                      onChange={(e) =>
                        updateMember(idx, { description: e.target.value })
                      }
                      placeholder="What this member specializes in"
                      required
                    />
                    <label className="field-label">Member system prompt</label>
                    <textarea
                      className="input-field ma-textarea"
                      value={member.systemPrompt}
                      onChange={(e) =>
                        updateMember(idx, { systemPrompt: e.target.value })
                      }
                      placeholder="You are a specialist team member..."
                      rows={3}
                      required
                    />
                  </div>
                ))}
              </section>
            </div>

            <div className="ma-modal-footer">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setDraft(null)}
              >
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                <Save size={13} />
                {busy ? 'Saving...' : 'Save Team'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};
