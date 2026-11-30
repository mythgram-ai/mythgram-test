import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Users,
  Plus,
  Trash2,
  Menu,
  Settings,
  Save,
  X,
  Upload,
  Pencil,
  Crown,
  UserRound,
  MessageSquare,
  ArrowRight,
  MoreVertical,
  Copy,
} from 'lucide-react';
import {
  DEFAULT_MULTI_AGENT_LOGO,
  deleteMultiAgentTeam,
  fetchMultiAgentTeam,
  fetchMultiAgentTeams,
  saveMultiAgentTeam,
  type MultiAgentTeamSummary,
  type MultiAgentTeamView,
} from '../lib/multiAgentApi';

interface MultiAgentPageProps {
  onOpenSettings: () => void;
  onOpenSidebar: () => void;
  onOpenTeamChat: (teamId: string, agentId?: string) => void;
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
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
  leaderName: string;
  leaderDescription: string;
  leaderSystemPrompt: string;
  leaderLogoPreview: string;
  leaderLogoDataUrl?: string;
  useDefaultLeaderLogo: boolean;
  members: MemberDraft[];
}

function emptyMember(): MemberDraft {
  return {
    name: '',
    description: '',
    systemPrompt: '',
    logoPreview: DEFAULT_MULTI_AGENT_LOGO,
    useDefaultLogo: true,
  };
}

function newTeamDraft(): TeamDraft {
  return {
    name: '',
    description: '',
    leaderName: '',
    leaderDescription: '',
    leaderSystemPrompt: '',
    leaderLogoPreview: DEFAULT_MULTI_AGENT_LOGO,
    useDefaultLeaderLogo: true,
    members: [],
  };
}

const StatusDot: React.FC<{ status: string }> = ({ status }) => {
  const cls =
    status === 'working' || status === 'running'
      ? 'is-working'
      : status === 'failed' || status === 'error'
      ? 'is-error'
      : status === 'completed'
      ? 'is-done'
      : status === 'waiting'
      ? 'is-waiting'
      : 'is-idle';
  return <span className={`ma-status-dot ${cls}`} title={status} />;
};

export const MultiAgentPage: React.FC<MultiAgentPageProps> = ({
  onOpenSettings,
  onOpenSidebar,
  onOpenTeamChat,
}) => {
  const [teams, setTeams] = useState<MultiAgentTeamSummary[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [selectedView, setSelectedView] = useState<MultiAgentTeamView | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [menuOpenTeamId, setMenuOpenTeamId] = useState<string | null>(null);
  const [pendingEditTeamId, setPendingEditTeamId] = useState<string | null>(null);

  const loadTeams = useCallback(async () => {
    const list = await fetchMultiAgentTeams();
    setTeams(list);
    setLoading(false);
    return list;
  }, []);

  useEffect(() => {
    void loadTeams().then((list) => {
      if (!selectedTeamId && list.length > 0) setSelectedTeamId(list[0].id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Opening "Edit team" from a card menu selects the team first, so wait for its detail.
  useEffect(() => {
    if (!pendingEditTeamId || !selectedView) return;
    if (selectedView.team.id !== pendingEditTeamId) return;
    setPendingEditTeamId(null);
    setDraft({
      id: selectedView.team.id,
      name: selectedView.team.name,
      description: selectedView.team.description,
      leaderName: selectedView.leader.name,
      leaderDescription: selectedView.leader.description,
      leaderSystemPrompt: selectedView.leader.system_prompt,
      leaderLogoPreview: selectedView.leader.logo || DEFAULT_MULTI_AGENT_LOGO,
      useDefaultLeaderLogo: !selectedView.leader.logo?.startsWith('/api/'),
      members: selectedView.members.map((m) => ({
        id: m.agent_id,
        name: m.name,
        description: m.description,
        systemPrompt: m.system_prompt,
        logoPreview: m.logo || DEFAULT_MULTI_AGENT_LOGO,
        useDefaultLogo: !m.logo?.startsWith('/api/'),
      })),
    });
    setError('');
  }, [pendingEditTeamId, selectedView]);

  useEffect(() => {
    if (!selectedTeamId) {
      setSelectedView(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    fetchMultiAgentTeam(selectedTeamId).then((view) => {
      if (!cancelled) {
        setSelectedView(view);
        setDetailLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [selectedTeamId]);

  useEffect(() => {
    if (!menuOpenTeamId) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('.ma-card-menu') || target.closest('.ma-card-menu-btn')) return;
      setMenuOpenTeamId(null);
    };
    window.addEventListener('mousedown', onDocClick);
    return () => window.removeEventListener('mousedown', onDocClick);
  }, [menuOpenTeamId]);

  const handleDuplicateTeam = (teamId: string) => {
    // Open the create form pre-filled from an existing team (new IDs on save).
    if (teamId !== selectedTeamId) {
      setSelectedTeamId(teamId);
    }
    const view = selectedTeamId === teamId ? selectedView : null;
    if (!view) {
      // Wait for the detail fetch triggered by setSelectedTeamId, then prefill.
      fetchMultiAgentTeam(teamId).then((fetched) => {
        if (!fetched) return;
        setDraft({
          name: `${fetched.team.name} copy`,
          description: fetched.team.description,
          leaderName: fetched.leader.name,
          leaderDescription: fetched.leader.description,
          leaderSystemPrompt: fetched.leader.system_prompt,
          leaderLogoPreview: DEFAULT_MULTI_AGENT_LOGO,
          useDefaultLeaderLogo: true,
          members: fetched.members.map((m) => ({
            name: m.name,
            description: m.description,
            systemPrompt: m.system_prompt,
            logoPreview: DEFAULT_MULTI_AGENT_LOGO,
            useDefaultLogo: true,
          })),
        });
        setError('');
      });
      return;
    }
    setDraft({
      name: `${view.team.name} copy`,
      description: view.team.description,
      leaderName: view.leader.name,
      leaderDescription: view.leader.description,
      leaderSystemPrompt: view.leader.system_prompt,
      leaderLogoPreview: DEFAULT_MULTI_AGENT_LOGO,
      useDefaultLeaderLogo: true,
      members: view.members.map((m) => ({
        name: m.name,
        description: m.description,
        systemPrompt: m.system_prompt,
        logoPreview: DEFAULT_MULTI_AGENT_LOGO,
        useDefaultLogo: true,
      })),
    });
    setError('');
  };

  const handleOpenCreate = () => {
    setDraft(newTeamDraft());
    setError('');
  };

  const handleOpenEdit = () => {
    if (!selectedView) return;
    setDraft({
      id: selectedView.team.id,
      name: selectedView.team.name,
      description: selectedView.team.description,
      leaderName: selectedView.leader.name,
      leaderDescription: selectedView.leader.description,
      leaderSystemPrompt: selectedView.leader.system_prompt,
      leaderLogoPreview: selectedView.leader.logo || DEFAULT_MULTI_AGENT_LOGO,
      useDefaultLeaderLogo: !selectedView.leader.logo?.startsWith('/api/'),
      members: selectedView.members.map((m) => ({
        id: m.agent_id,
        name: m.name,
        description: m.description,
        systemPrompt: m.system_prompt,
        logoPreview: m.logo || DEFAULT_MULTI_AGENT_LOGO,
        useDefaultLogo: !m.logo?.startsWith('/api/'),
      })),
    });
    setError('');
  };

  const updateDraft = (patch: Partial<TeamDraft>) =>
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));

  const updateMember = (idx: number, patch: Partial<MemberDraft>) =>
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            members: prev.members.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
          }
        : prev
    );

  const addMember = () =>
    setDraft((prev) => (prev ? { ...prev, members: [...prev.members, emptyMember()] } : prev));

  const removeMember = (idx: number) =>
    setDraft((prev) =>
      prev ? { ...prev, members: prev.members.filter((_, i) => i !== idx) } : prev
    );

  const handleLeaderLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !draft) return;
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image file (PNG, JPEG, WEBP, GIF, or SVG).');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError('Logo file is too large. Maximum size is 2 MB.');
      return;
    }
    const dataUrl = await readFileAsDataUrl(file);
    updateDraft({ leaderLogoDataUrl: dataUrl, leaderLogoPreview: dataUrl, useDefaultLeaderLogo: false });
    setError('');
  };

  const handleMemberLogo = async (idx: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image file (PNG, JPEG, WEBP, GIF, or SVG).');
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setError('Logo file is too large. Maximum size is 2 MB.');
      return;
    }
    const dataUrl = await readFileAsDataUrl(file);
    updateMember(idx, { logoDataUrl: dataUrl, logoPreview: dataUrl, useDefaultLogo: false });
    setError('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await saveMultiAgentTeam({
        id: draft.id,
        name: draft.name,
        description: draft.description,
        leaderName: draft.leaderName,
        leaderDescription: draft.leaderDescription,
        leaderSystemPrompt: draft.leaderSystemPrompt,
        leaderLogoDataUrl: draft.leaderLogoDataUrl,
        useDefaultLeaderLogo: draft.useDefaultLeaderLogo && !draft.leaderLogoDataUrl,
        members: draft.members.map((m) => ({
          id: m.id,
          name: m.name,
          description: m.description,
          systemPrompt: m.systemPrompt,
          logoDataUrl: m.logoDataUrl,
          useDefaultLogo: m.useDefaultLogo && !m.logoDataUrl,
        })),
      });
      if (!res.ok) {
        setError(res.error || 'Failed to save team.');
        return;
      }
      const savedId = res.team?.id;
      await loadTeams();
      if (savedId) setSelectedTeamId(savedId);
      setDraft(null);
    } catch (err: any) {
      setError(err?.message || 'Error saving team.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (teamId: string) => {
    if (!window.confirm('Delete this multi-agent team and all of its conversations?')) return;
    await deleteMultiAgentTeam(teamId);
    const list = await loadTeams();
    if (selectedTeamId === teamId) setSelectedTeamId(list[0]?.id || null);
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
            <span>Multi-Agent Teams</span>
            <span className="version-block">{teams.length} teams</span>
          </div>
        </div>
        <div className="topbar-right">
          <button type="button" className="btn-primary inline-center" onClick={handleOpenCreate}>
            <Plus size={13} />
            Create Team
          </button>
          <button type="button" className="topbar-btn" onClick={onOpenSettings}>
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <div className="ma-layout">
        {/* Team list */}
        <aside className="ma-team-list">
          <div className="ma-team-list-label">TEAMS</div>
          {loading && <div className="ma-empty">Loading teams…</div>}
          {!loading && teams.length === 0 && (
            <div className="ma-empty">
              No multi-agent teams yet.
              <button type="button" className="ma-link-btn" onClick={handleOpenCreate}>
                Create your first team
              </button>
            </div>
          )}
          {teams.map((t) => (
            <div key={t.id} className="ma-team-card-wrap">
              <button
                type="button"
                className={`ma-team-card ${selectedTeamId === t.id ? 'is-active' : ''}`}
                onClick={() => setSelectedTeamId(t.id)}
              >
                <img
                  className="ma-team-avatar"
                  src={t.leader_logo || DEFAULT_MULTI_AGENT_LOGO}
                  alt=""
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                  }}
                />
                <span className="ma-team-card-body">
                  <span className="ma-team-card-name">{t.name}</span>
                  <span className="ma-team-card-meta">
                    {t.member_count + 1} agents
                    {t.running_count > 0 && (
                      <span className="ma-running-pill">
                        <span className="ma-running-dot" /> {t.running_count} live
                      </span>
                    )}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="icon-btn ma-card-menu-btn"
                title="Team options"
                aria-haspopup="menu"
                aria-expanded={menuOpenTeamId === t.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpenTeamId((prev) => (prev === t.id ? null : t.id));
                }}
              >
                <MoreVertical size={14} />
              </button>
              {menuOpenTeamId === t.id && (
                <div className="ma-card-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpenTeamId(null);
                      setSelectedTeamId(t.id);
                      onOpenTeamChat(t.id);
                    }}
                  >
                    <MessageSquare size={12} /> Open chat
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpenTeamId(null);
                      setSelectedTeamId(t.id);
                      // Edit opens after the detail fetch settles.
                      setPendingEditTeamId(t.id);
                    }}
                  >
                    <Pencil size={12} /> Edit team
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpenTeamId(null);
                      handleDuplicateTeam(t.id);
                    }}
                  >
                    <Copy size={12} /> Duplicate
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpenTeamId(null);
                      void navigator.clipboard?.writeText(t.id).catch(() => undefined);
                    }}
                  >
                    <Copy size={12} /> Copy team ID
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="ma-danger"
                    onClick={() => {
                      setMenuOpenTeamId(null);
                      void handleDelete(t.id);
                    }}
                  >
                    <Trash2 size={12} /> Delete team
                  </button>
                </div>
              )}
            </div>
          ))}
        </aside>

        {/* Team detail */}
        <section className="ma-detail">
          {!selectedTeamId && (
            <div className="ma-detail-empty">
              <Users size={40} strokeWidth={1.2} />
              <p>Select a team to view its leader, members, and conversations.</p>
            </div>
          )}
          {selectedTeamId && detailLoading && <div className="ma-empty">Loading team…</div>}
          {selectedView && !detailLoading && (
            <>
              <div className="ma-detail-head">
                <div className="ma-detail-title">
                  <img
                    className="ma-detail-leader-avatar"
                    src={selectedView.leader.logo}
                    alt=""
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                    }}
                  />
                  <div>
                    <h2>{selectedView.team.name}</h2>
                    <p>
                      {selectedView.team.description ||
                        `${selectedView.members.length + 1} agents`}
                    </p>
                  </div>
                </div>
                <div className="ma-detail-actions">
                  <button
                    type="button"
                    className="btn-primary inline-center"
                    onClick={() => onOpenTeamChat(selectedView.team.id, selectedView.leader.agent_id)}
                  >
                    <MessageSquare size={13} />
                    Open Chat
                  </button>
                  <button type="button" className="btn-secondary inline-center" onClick={handleOpenEdit}>
                    <Pencil size={13} />
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn-secondary inline-center ma-danger"
                    onClick={() => handleDelete(selectedView.team.id)}
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                </div>
              </div>

              {/* Roster cards */}
              <div className="ma-roster">
                <div className="ma-roster-heading">
                  <Crown size={13} /> Team Leader
                </div>
                <div className="ma-agent-card ma-agent-leader">
                  <img
                    src={selectedView.leader.logo}
                    alt=""
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                    }}
                  />
                  <div className="ma-agent-card-body">
                    <div className="ma-agent-name">
                      {selectedView.leader.name}
                      <StatusDot status={selectedView.leader.status.status} />
                    </div>
                    <div className="ma-agent-desc">{selectedView.leader.description}</div>
                  </div>
                  <button
                    type="button"
                    className="ma-chat-btn"
                    onClick={() => onOpenTeamChat(selectedView.team.id, selectedView.leader.agent_id)}
                  >
                    Chat <ArrowRight size={12} />
                  </button>
                </div>

                <div className="ma-roster-heading">
                  <UserRound size={13} /> Team Members ({selectedView.members.length})
                </div>
                {selectedView.members.length === 0 && (
                  <div className="ma-empty">No members yet. Edit the team to add members.</div>
                )}
                <div className="ma-members-grid">
                  {selectedView.members.map((m) => (
                    <div key={m.agent_id} className="ma-agent-card">
                      <img
                        src={m.logo}
                        alt=""
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                        }}
                      />
                      <div className="ma-agent-card-body">
                        <div className="ma-agent-name">
                          {m.name}
                          <StatusDot status={m.status.status} />
                        </div>
                        <div className="ma-agent-desc">{m.description}</div>
                      </div>
                      <button
                        type="button"
                        className="ma-chat-btn"
                        onClick={() => onOpenTeamChat(selectedView.team.id, m.agent_id)}
                      >
                        Chat <ArrowRight size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Create / Edit modal */}
      {draft && (
        <div className="modal-backdrop" onClick={() => !busy && setDraft(null)}>
          <form className="ma-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSave}>
            <div className="workspace-modal-title">
              <span>{draft.id ? 'Edit Multi-Agent Team' : 'Create Multi-Agent Team'}</span>
              <button type="button" className="icon-btn" onClick={() => setDraft(null)}>
                <X size={16} />
              </button>
            </div>

            {error && <div className="ma-form-error">{error}</div>}

            <div className="ma-modal-scroll">
              <div className="ma-form-section">
                <div className="ma-section-title">
                  <Crown size={13} /> Team Leader
                </div>
                <div className="form-grid-2">
                  <div>
                    <label className="field-label">Team Name *</label>
                    <input
                      required
                      className="input-field"
                      placeholder="e.g. Product Squad"
                      value={draft.name}
                      onChange={(e) => updateDraft({ name: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label">Team Description</label>
                    <input
                      className="input-field"
                      placeholder="What this team does"
                      value={draft.description}
                      onChange={(e) => updateDraft({ description: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label">Leader Name *</label>
                    <input
                      required
                      className="input-field"
                      placeholder="e.g. Ada"
                      value={draft.leaderName}
                      onChange={(e) => updateDraft({ leaderName: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label">Leader Description</label>
                    <input
                      className="input-field"
                      placeholder="What the leader coordinates"
                      value={draft.leaderDescription}
                      onChange={(e) => updateDraft({ leaderDescription: e.target.value })}
                    />
                  </div>
                </div>

                <div className="ma-logo-row">
                  <img
                    className="ma-logo-preview"
                    src={draft.leaderLogoPreview}
                    alt=""
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                    }}
                  />
                  <label className="btn-secondary inline-center ma-upload-btn">
                    <Upload size={12} />
                    Upload leader logo
                    <input
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={handleLeaderLogo}
                    />
                  </label>
                </div>

                <div>
                  <label className="field-label">Leader System Prompt *</label>
                  <textarea
                    required
                    rows={4}
                    className="input-field"
                    placeholder="Instructions defining the leader's role, delegation strategy, and output format…"
                    value={draft.leaderSystemPrompt}
                    onChange={(e) => updateDraft({ leaderSystemPrompt: e.target.value })}
                  />
                </div>
              </div>

              <div className="ma-form-section">
                <div className="ma-section-title-row">
                  <div className="ma-section-title">
                    <UserRound size={13} /> Team Members ({draft.members.length})
                  </div>
                  <button type="button" className="btn-secondary inline-center" onClick={addMember}>
                    <Plus size={13} />
                    Add Team Member
                  </button>
                </div>

                {draft.members.length === 0 && (
                  <div className="ma-empty">
                    No members yet. Use “Add Team Member” to add as many specialists as you need.
                  </div>
                )}

                {draft.members.map((m, idx) => (
                  <div key={idx} className="ma-member-editor">
                    <div className="ma-member-editor-head">
                      <span>Member #{idx + 1}</span>
                      <button
                        type="button"
                        className="icon-btn ma-member-remove"
                        onClick={() => removeMember(idx)}
                        title="Remove member"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    <div className="form-grid-2">
                      <div>
                        <label className="field-label">Member Name *</label>
                        <input
                          required
                          className="input-field"
                          placeholder="e.g. Rex"
                          value={m.name}
                          onChange={(e) => updateMember(idx, { name: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="field-label">Member Description</label>
                        <input
                          className="input-field"
                          placeholder="Specialization"
                          value={m.description}
                          onChange={(e) => updateMember(idx, { description: e.target.value })}
                        />
                      </div>
                    </div>
                    <div className="ma-logo-row">
                      <img
                        className="ma-logo-preview is-small"
                        src={m.logoPreview}
                        alt=""
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = DEFAULT_MULTI_AGENT_LOGO;
                        }}
                      />
                      <label className="btn-secondary inline-center ma-upload-btn">
                        <Upload size={12} />
                        Upload member logo
                        <input
                          type="file"
                          accept="image/*"
                          style={{ display: 'none' }}
                          onChange={(e) => handleMemberLogo(idx, e)}
                        />
                      </label>
                    </div>
                    <div>
                      <label className="field-label">Member System Prompt *</label>
                      <textarea
                        required
                        rows={3}
                        className="input-field"
                        placeholder="Instructions defining this member's role and how it reports back to the leader…"
                        value={m.systemPrompt}
                        onChange={(e) => updateMember(idx, { systemPrompt: e.target.value })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="workspace-footer">
              <button type="button" className="btn-secondary" onClick={addMember}>
                <Plus size={13} />
                Add Member
              </button>
              <div className="workspace-footer-buttons">
                <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary inline-center" disabled={busy}>
                  <Save size={13} />
                  {busy ? 'Saving…' : draft.id ? 'Save Changes' : 'Create Team'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </main>
  );
};