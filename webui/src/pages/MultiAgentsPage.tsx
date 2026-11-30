import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Users,
  Plus,
  Trash2,
  Check,
  Menu,
  Settings,
  Save,
  X,
  Upload,
  Pencil,
  Power,
  Image as ImageIcon,
  MoreVertical,
  MessageSquare,
  Crown,
  UserPlus,
  Loader2,
  History,
} from 'lucide-react';

interface PersonaItem {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  logo: string | null;
  tools: string[];
  created_at: number;
  updated_at: number;
}

interface TeamItem {
  id: string;
  name: string;
  description: string;
  logo: string | null;
  leader: PersonaItem;
  members: PersonaItem[];
  context_mode: '' | 'compact' | 'sliding' | 'off';
  is_active: boolean;
  created_at: number;
  updated_at: number;
}

interface TeamChatItem {
  id: string;
  team_id: string;
  title: string;
  status: string;
  is_running: boolean;
  created_at: number;
  updated_at: number;
}

interface PersonaDraft {
  id?: string;
  name: string;
  description: string;
  systemPrompt: string;
  logoDataUrl?: string;
  logoPreview: string;
  removeLogo: boolean;
}

interface TeamDraft {
  id?: string;
  name: string;
  description: string;
  contextMode: '' | 'compact' | 'sliding' | 'off';
  logoDataUrl?: string;
  logoPreview: string;
  removeLogo: boolean;
  leader: PersonaDraft;
  members: PersonaDraft[];
}

interface MultiAgentsPageProps {
  onOpenSettings: () => void;
  onOpenSidebar: () => void;
  onOpenSession: (sessionId: string) => void;
}

const DEFAULT_LOGO = '/logo.svg';
const MAX_LOGO_FILE_BYTES = 2 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

const Logo: React.FC<{ src: string | null; size: number; radius?: number }> = ({
  src,
  size,
  radius = 8,
}) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        overflow: 'hidden',
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#000000',
        border: '1px solid #262626',
      }}
    >
      <img
        src={failed || !src ? DEFAULT_LOGO : src}
        alt=""
        onError={() => setFailed(true)}
        style={{ width: '100%', height: '100%', objectFit: 'cover' }}
      />
    </span>
  );
};

const LogoPicker: React.FC<{
  preview: string;
  onPick: (dataUrl: string) => void;
  onReset: () => void;
  size?: number;
}> = ({ preview, onPick, onReset, size = 64 }) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState('');

  const handleChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Choose a PNG, JPEG, WEBP, GIF, or SVG image.');
      return;
    }
    if (file.size > MAX_LOGO_FILE_BYTES) {
      setError('Logo is too large. Maximum size is 2 MB.');
      return;
    }
    try {
      onPick(await readFileAsDataUrl(file));
      setError('');
    } catch (err: any) {
      setError(err?.message || 'Could not read the image.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <Logo src={preview} size={size} radius={12} />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn-secondary inline-center"
          style={{ padding: '3px 8px', fontSize: 11 }}
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={11} />
          Logo
        </button>
        <button
          type="button"
          className="btn-secondary inline-center"
          style={{ padding: '3px 8px', fontSize: 11 }}
          onClick={onReset}
        >
          <ImageIcon size={11} />
          Default
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        style={{ display: 'none' }}
        onChange={handleChange}
      />
      {error && <span style={{ fontSize: 10.5, color: '#fca5a5' }}>{error}</span>}
    </div>
  );
};

const emptyPersona = (): PersonaDraft => ({
  name: '',
  description: '',
  systemPrompt: '',
  logoPreview: DEFAULT_LOGO,
  removeLogo: false,
});

const personaToDraft = (persona: PersonaItem): PersonaDraft => ({
  id: persona.id,
  name: persona.name,
  description: persona.description,
  systemPrompt: persona.system_prompt,
  logoPreview: persona.logo || DEFAULT_LOGO,
  removeLogo: false,
});

const CONTEXT_METHODS: { value: TeamDraft['contextMode']; label: string; hint: string }[] = [
  {
    value: '',
    label: 'Use Settings → Context',
    hint: "Follow the context method currently selected for the main agent.",
  },
  {
    value: 'compact',
    label: 'Context Compaction',
    hint: 'Summarize and compact leader/member context at the trigger threshold.',
  },
  {
    value: 'sliding',
    label: 'Sliding Window',
    hint: 'Drop the oldest eligible context when the window fills up.',
  },
  {
    value: 'off',
    label: 'Off',
    hint: 'No automatic context management for this team.',
  },
];

export const MultiAgentsPage: React.FC<MultiAgentsPageProps> = ({
  onOpenSettings,
  onOpenSidebar,
  onOpenSession,
}) => {
  const [teams, setTeams] = useState<TeamItem[]>([]);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [menuTeamId, setMenuTeamId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [openingChatId, setOpeningChatId] = useState<string | null>(null);
  const [teamChats, setTeamChats] = useState<TeamChatItem[]>([]);

  const loadTeams = useCallback(async () => {
    try {
      const res = await fetch('/api/multi-agent/teams');
      const data = await res.json();
      if (Array.isArray(data.teams)) setTeams(data.teams);
      setActiveTeamId(data.activeTeamId || null);
      setSelectedTeamId((prev) => {
        if (prev && data.teams?.some((t: TeamItem) => t.id === prev)) return prev;
        return data.teams?.[0]?.id || null;
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  const selectedTeam = teams.find((t) => t.id === selectedTeamId) || null;

  // Lazy chat history for the selected team, loaded on demand only.
  const loadTeamChats = useCallback(async (teamId: string) => {
    try {
      const res = await fetch(
        `/api/multi-agent/sessions?teamId=${encodeURIComponent(teamId)}`
      );
      const data = await res.json();
      setTeamChats(Array.isArray(data.sessions) ? data.sessions : []);
    } catch {
      setTeamChats([]);
    }
  }, []);

  useEffect(() => {
    if (!selectedTeamId || draft) {
      setTeamChats([]);
      return;
    }
    void loadTeamChats(selectedTeamId);
  }, [selectedTeamId, draft, loadTeamChats]);

  const startCreate = () => {
    setDraft({
      name: '',
      description: '',
      contextMode: '',
      logoPreview: DEFAULT_LOGO,
      removeLogo: false,
      leader: emptyPersona(),
      members: [],
    });
    setSelectedTeamId(null);
    setErrorMessage('');
    setStatusMessage('');
  };

  const startEdit = (team: TeamItem) => {
    setDraft({
      id: team.id,
      name: team.name,
      description: team.description,
      contextMode: team.context_mode,
      logoPreview: team.logo || DEFAULT_LOGO,
      removeLogo: false,
      leader: personaToDraft(team.leader),
      members: team.members.map(personaToDraft),
    });
    setErrorMessage('');
    setStatusMessage('');
  };

  const updateDraft = (patch: Partial<TeamDraft>) =>
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));

  const updatePersona = (
    which: 'leader' | number,
    patch: Partial<PersonaDraft>
  ) => {
    setDraft((prev) => {
      if (!prev) return prev;
      if (which === 'leader') {
        return { ...prev, leader: { ...prev.leader, ...patch } };
      }
      const members = prev.members.map((m, i) => (i === which ? { ...m, ...patch } : m));
      return { ...prev, members };
    });
  };

  const addMember = () =>
    setDraft((prev) => (prev ? { ...prev, members: [...prev.members, emptyPersona()] } : prev));

  const removeMember = (index: number) =>
    setDraft((prev) =>
      prev ? { ...prev, members: prev.members.filter((_, i) => i !== index) } : prev
    );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await fetch('/api/multi-agent/teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: draft.id,
          name: draft.name,
          description: draft.description,
          contextMode: draft.contextMode,
          logoDataUrl: draft.logoDataUrl,
          removeLogo: !draft.logoDataUrl && draft.removeLogo,
          leader: {
            id: draft.leader.id,
            name: draft.leader.name,
            description: draft.leader.description,
            systemPrompt: draft.leader.systemPrompt,
            logoDataUrl: draft.leader.logoDataUrl,
            removeLogo: !draft.leader.logoDataUrl && draft.leader.removeLogo,
          },
          members: draft.members.map((m) => ({
            id: m.id,
            name: m.name,
            description: m.description,
            systemPrompt: m.systemPrompt,
            logoDataUrl: m.logoDataUrl,
            removeLogo: !m.logoDataUrl && m.removeLogo,
          })),
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        setErrorMessage(data.error || 'Failed to save multi-agent team.');
        return;
      }
      const savedId: string | undefined = data.team?.id;
      const isNew = !draft.id;
      if (isNew && savedId) {
        await fetch(`/api/multi-agent/teams/${encodeURIComponent(savedId)}/activate`, {
          method: 'POST',
        });
      }
      await loadTeams();
      if (savedId) setSelectedTeamId(savedId);
      setDraft(null);
      setStatusMessage(isNew ? 'Multi-agent team created and activated.' : 'Team updated.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error saving team.');
    } finally {
      setBusy(false);
    }
  };

  const handleActivate = async (id: string | null) => {
    setBusy(true);
    setErrorMessage('');
    try {
      const res = await fetch(
        id
          ? `/api/multi-agent/teams/${encodeURIComponent(id)}/activate`
          : '/api/multi-agent/deactivate',
        { method: 'POST' }
      );
      const data = await res.json();
      if (!data.ok) {
        setErrorMessage(data.error || 'Failed to activate team.');
        return;
      }
      setActiveTeamId(data.activeTeamId || null);
      await loadTeams();
      setStatusMessage(id ? 'Team activated.' : 'Team deactivated.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error activating team.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (team: TeamItem) => {
    if (
      !window.confirm(
        `Delete multi-agent team "${team.name}"? Its configuration and logos are removed.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/multi-agent/teams/${encodeURIComponent(team.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!data.ok) {
        setErrorMessage(data.error || 'Failed to delete team.');
        return;
      }
      if (draft?.id === team.id) setDraft(null);
      await loadTeams();
      setStatusMessage('Multi-agent team deleted.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Error deleting team.');
    } finally {
      setBusy(false);
      setMenuTeamId(null);
    }
  };

  const openChat = async (team: TeamItem) => {
    setOpeningChatId(team.id);
    setErrorMessage('');
    try {
      const res = await fetch('/api/multi-agent/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId: team.id }),
      });
      const data = await res.json();
      if (!data.ok || !data.session?.id) {
        setErrorMessage(data.error || 'Could not open team chat.');
        return;
      }
      onOpenSession(data.session.id);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not open team chat.');
    } finally {
      setOpeningChatId(null);
      setMenuTeamId(null);
    }
  };

  const textInput = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    placeholder: string,
    rows?: number
  ) => (
    <div>
      <label className="field-label">{label}</label>
      {rows ? (
        <textarea
          rows={rows}
          className="input-field"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          className="input-field"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );

  const renderPersonaEditor = (persona: PersonaDraft, which: 'leader' | number, removable: boolean) => (
    <div
      key={which === 'leader' ? 'leader' : `member-${which}`}
      style={{
        border: '1px solid #1f1f1f',
        borderRadius: 10,
        padding: 12,
        display: 'flex',
        gap: 12,
        flexWrap: 'wrap',
        backgroundColor: '#000000',
      }}
    >
      <LogoPicker
        preview={persona.logoPreview}
        size={which === 'leader' ? 64 : 52}
        onPick={(dataUrl) =>
          updatePersona(which, {
            logoDataUrl: dataUrl,
            logoPreview: dataUrl,
            removeLogo: false,
          })
        }
        onReset={() =>
          updatePersona(which, {
            logoDataUrl: undefined,
            logoPreview: DEFAULT_LOGO,
            removeLogo: true,
          })
        }
      />
      <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {which === 'leader' ? <Crown size={13} /> : <Users size={13} />}
          <span style={{ fontSize: 11.5, fontWeight: 600, color: '#a1a1a1' }}>
            {which === 'leader' ? 'TEAM LEADER' : `TEAM MEMBER ${Number(which) + 1}`}
          </span>
          {removable && (
            <button
              type="button"
              className="icon-btn"
              title="Remove member"
              style={{ marginLeft: 'auto' }}
              onClick={() => removeMember(Number(which))}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
        {textInput('Name', persona.name, (v) => updatePersona(which, { name: v }), 'e.g. Frontend Specialist')}
        {textInput(
          'Description',
          persona.description,
          (v) => updatePersona(which, { description: v }),
          'What this agent is responsible for...',
          2
        )}
        {textInput(
          'System Prompt',
          persona.systemPrompt,
          (v) => updatePersona(which, { systemPrompt: v }),
          'Instructions for this agent...',
          5
        )}
      </div>
    </div>
  );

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
            New Team
          </button>
          <button type="button" className="topbar-btn" onClick={onOpenSettings}>
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </header>

      <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {/* Team cards */}
        <div
          style={{
            width: 'clamp(260px, 30%, 360px)',
            borderRight: '1px solid #1f1f1f',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: '#000000',
            overflowY: 'auto',
            padding: 8,
            gap: 6,
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 600, color: '#7d7d7d', padding: '4px 6px' }}>
            TEAMS ({teams.length})
          </div>
          {teams.length === 0 && (
            <div style={{ padding: '4px 8px', fontSize: 11.5, color: '#7d7d7d', lineHeight: 1.5 }}>
              No multi-agent teams yet. Create a leader, add members, and hand work off
              between them.
            </div>
          )}
          {teams.map((team) => (
            <div
              key={team.id}
              onClick={() => {
                setSelectedTeamId(team.id);
                setDraft(null);
                setMenuTeamId(null);
              }}
              style={{
                position: 'relative',
                padding: '9px 11px',
                borderRadius: 8,
                cursor: 'pointer',
                backgroundColor: '#000000',
                border:
                  !draft && selectedTeamId === team.id
                    ? '1px solid #303030'
                    : '1px solid #1f1f1f',
                display: 'flex',
                alignItems: 'center',
                gap: 9,
              }}
            >
              <Logo src={team.logo} size={32} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span
                    style={{
                      fontWeight: 600,
                      fontSize: 12.5,
                      color: '#ededed',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {team.name}
                  </span>
                  {activeTeamId === team.id && (
                    <span
                      style={{
                        fontSize: 9.5,
                        padding: '1px 5px',
                        borderRadius: 4,
                        backgroundColor: 'rgba(34,197,94,0.16)',
                        color: '#4ade80',
                      }}
                    >
                      ACTIVE
                    </span>
                  )}
                </div>
                <div
                  style={{
                    fontSize: 11,
                    color: '#a1a1a1',
                    marginTop: 2,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {team.leader.name} + {team.members.length} member
                  {team.members.length === 1 ? '' : 's'}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="ma-open-chat-btn"
                  title="Open chat"
                  onClick={(e) => {
                    e.stopPropagation();
                    void openChat(team);
                  }}
                >
                  {openingChatId === team.id ? (
                    <Loader2 size={11} className="spin" />
                  ) : (
                    <MessageSquare size={11} />
                  )}
                  <span>Open Chat</span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="More options"
                  aria-haspopup="menu"
                  aria-expanded={menuTeamId === team.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuTeamId((prev) => (prev === team.id ? null : team.id));
                  }}
                >
                  <MoreVertical size={13} />
                </button>
              </div>

              {menuTeamId === team.id && (
                <div
                  role="menu"
                  className="card-menu"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuTeamId(null);
                      void openChat(team);
                    }}
                  >
                    <MessageSquare size={12} />
                    Open Chat
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuTeamId(null);
                      void handleActivate(activeTeamId === team.id ? null : team.id);
                    }}
                  >
                    <Power size={12} />
                    {activeTeamId === team.id ? 'Deactivate' : 'Activate'}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuTeamId(null);
                      startEdit(team);
                    }}
                  >
                    <Pencil size={12} />
                    Edit Team
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuTeamId(null);
                      setSelectedTeamId(team.id);
                      setDraft(null);
                      void loadTeamChats(team.id);
                    }}
                  >
                    <History size={12} />
                    Chat History
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    style={{ color: '#f87171' }}
                    onClick={() => void handleDelete(team)}
                  >
                    <Trash2 size={12} />
                    Delete Team
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Detail / editor */}
        <div style={{ flex: 1, overflowY: 'auto', padding: 18, backgroundColor: '#000000' }}>
          {statusMessage && !draft && (
            <div
              style={{
                maxWidth: 860,
                marginBottom: 12,
                padding: '8px 10px',
                borderRadius: 6,
                backgroundColor: 'rgba(34,197,94,0.12)',
                color: '#86efac',
                fontSize: 12,
              }}
            >
              {statusMessage}
            </div>
          )}
          {errorMessage && !draft && (
            <div
              style={{
                maxWidth: 860,
                marginBottom: 12,
                padding: '8px 10px',
                borderRadius: 6,
                backgroundColor: 'rgba(239,68,68,0.15)',
                color: '#fca5a5',
                fontSize: 12,
              }}
            >
              {errorMessage}
            </div>
          )}

          {draft ? (
            <form
              onSubmit={handleSave}
              style={{ maxWidth: 860, display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: 18, color: '#ededed' }}>
                    {draft.id ? 'Edit Multi-Agent Team' : 'Create Multi-Agent Team'}
                  </h2>
                  <p style={{ margin: '4px 0 0 0', fontSize: 12.5, color: '#a1a1a1' }}>
                    The leader and every member are full Mythgram agents with all tools. They
                    hand work off to each other through the team tools.
                  </p>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setDraft(null)}
                  title="Close editor"
                >
                  <X size={16} />
                </button>
              </div>

              {errorMessage && (
                <div
                  style={{
                    padding: '8px 10px',
                    borderRadius: 6,
                    backgroundColor: 'rgba(239,68,68,0.15)',
                    color: '#fca5a5',
                    fontSize: 12,
                  }}
                >
                  {errorMessage}
                </div>
              )}

              <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <LogoPicker
                  preview={draft.logoPreview}
                  size={72}
                  onPick={(dataUrl) =>
                    updateDraft({ logoDataUrl: dataUrl, logoPreview: dataUrl, removeLogo: false })
                  }
                  onReset={() =>
                    updateDraft({ logoDataUrl: undefined, logoPreview: DEFAULT_LOGO, removeLogo: true })
                  }
                />
                <div style={{ flex: 1, minWidth: 240, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <label className="field-label">Team Name</label>
                    <input
                      required
                      className="input-field"
                      placeholder="e.g. Product Launch Squad"
                      value={draft.name}
                      onChange={(e) => updateDraft({ name: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="field-label">Team Description</label>
                    <textarea
                      rows={2}
                      className="input-field"
                      placeholder="What this team is responsible for..."
                      value={draft.description}
                      onChange={(e) => updateDraft({ description: e.target.value })}
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="field-label">Context Method</label>
                <select
                  className="input-field"
                  value={draft.contextMode}
                  onChange={(e) =>
                    updateDraft({ contextMode: e.target.value as TeamDraft['contextMode'] })
                  }
                >
                  {CONTEXT_METHODS.map((method) => (
                    <option key={method.value || 'default'} value={method.value}>
                      {method.label}
                    </option>
                  ))}
                </select>
                <div style={{ fontSize: 10.5, color: '#7d7d7d', marginTop: 4 }}>
                  {CONTEXT_METHODS.find((m) => m.value === draft.contextMode)?.hint}
                </div>
              </div>

              {renderPersonaEditor(draft.leader, 'leader', false)}

              <div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: 8,
                  }}
                >
                  <span className="field-label" style={{ margin: 0 }}>
                    Team Members ({draft.members.length})
                  </span>
                  <button
                    type="button"
                    className="btn-secondary inline-center"
                    style={{ padding: '4px 9px', fontSize: 11.5 }}
                    onClick={addMember}
                  >
                    <UserPlus size={12} />
                    Add Team Member
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {draft.members.length === 0 && (
                    <div style={{ fontSize: 11.5, color: '#7d7d7d' }}>
                      No members yet. Add as many team members as you need — there is no limit.
                    </div>
                  )}
                  {draft.members.map((member, index) =>
                    renderPersonaEditor(member, index, true)
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary inline-center"
                  disabled={busy}
                  style={{ opacity: busy ? 0.7 : 1 }}
                >
                  <Save size={13} />
                  {draft.id ? 'Save Changes' : 'Create Team'}
                </button>
              </div>
            </form>
          ) : selectedTeam ? (
            <div style={{ maxWidth: 860, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <Logo src={selectedTeam.logo} size={56} radius={12} />
                  <div>
                    <h2 style={{ margin: 0, fontSize: 18, color: '#ededed' }}>
                      {selectedTeam.name}
                    </h2>
                    <p style={{ margin: '4px 0 0 0', fontSize: 12.5, color: '#a1a1a1' }}>
                      {selectedTeam.description || 'No description'}
                    </p>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-primary inline-center"
                    disabled={openingChatId === selectedTeam.id}
                    onClick={() => void openChat(selectedTeam)}
                  >
                    {openingChatId === selectedTeam.id ? (
                      <Loader2 size={13} className="spin" />
                    ) : (
                      <MessageSquare size={13} />
                    )}
                    Open Chat
                  </button>
                  {activeTeamId === selectedTeam.id ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '5px 10px',
                        borderRadius: 6,
                        backgroundColor: 'rgba(34,197,94,0.14)',
                        border: '1px solid rgba(34,197,94,0.35)',
                        fontSize: 11.5,
                        color: '#4ade80',
                      }}
                    >
                      <Check size={12} />
                      Active Team
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn-secondary inline-center"
                      disabled={busy}
                      onClick={() => void handleActivate(selectedTeam.id)}
                    >
                      <Power size={13} />
                      Activate
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-secondary inline-center"
                    onClick={() => startEdit(selectedTeam)}
                  >
                    <Pencil size={13} />
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn-secondary inline-center"
                    style={{ color: '#f87171' }}
                    onClick={() => void handleDelete(selectedTeam)}
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                </div>
              </div>

              <div>
                <div className="field-label">Context Method</div>
                <div style={{ fontSize: 12, color: '#d4d4d4' }}>
                  {CONTEXT_METHODS.find((m) => m.value === selectedTeam.context_mode)?.label}
                </div>
              </div>

              <div>
                <div className="field-label">Team Leader</div>
                <div
                  style={{
                    display: 'flex',
                    gap: 10,
                    alignItems: 'flex-start',
                    padding: 10,
                    border: '1px solid #1f1f1f',
                    borderRadius: 8,
                  }}
                >
                  <Logo src={selectedTeam.leader.logo} size={40} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#ededed' }}>
                      {selectedTeam.leader.name}
                    </div>
                    <div style={{ fontSize: 11.5, color: '#a1a1a1', marginTop: 2 }}>
                      {selectedTeam.leader.description || 'No description'}
                    </div>
                    <div style={{ fontSize: 11, color: '#7d7d7d', marginTop: 6 }}>
                      {selectedTeam.leader.system_prompt.length.toLocaleString()} chars of
                      system prompt
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div className="field-label">Team Members ({selectedTeam.members.length})</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selectedTeam.members.length === 0 && (
                    <div style={{ fontSize: 11.5, color: '#7d7d7d' }}>
                      No members in this team yet.
                    </div>
                  )}
                  {selectedTeam.members.map((member) => (
                    <div
                      key={member.id}
                      style={{
                        display: 'flex',
                        gap: 10,
                        alignItems: 'flex-start',
                        padding: 10,
                        border: '1px solid #1f1f1f',
                        borderRadius: 8,
                      }}
                    >
                      <Logo src={member.logo} size={34} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: '#ededed' }}>
                          {member.name}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#a1a1a1', marginTop: 2 }}>
                          {member.description || 'No description'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="field-label">Chat History ({teamChats.length})</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {teamChats.length === 0 && (
                    <div style={{ fontSize: 11.5, color: '#7d7d7d' }}>
                      No team chats yet. Open a chat to start working with this team.
                    </div>
                  )}
                  {teamChats.map((chat) => (
                    <button
                      key={chat.id}
                      type="button"
                      className="ma-chat-history-row"
                      onClick={() => onOpenSession(chat.id)}
                    >
                      <MessageSquare size={12} />
                      <span className="ma-chat-history-title">{chat.title}</span>
                      {chat.is_running && <span className="running-dot" />}
                      <span className="ma-chat-history-time">
                        {new Date(chat.updated_at).toLocaleString()}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div style={{ maxWidth: 860, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                <Logo src={null} size={56} radius={12} />
                <div>
                  <h2 style={{ margin: 0, fontSize: 18, color: '#ededed' }}>Multi-Agent Teams</h2>
                  <p style={{ margin: '4px 0 0 0', fontSize: 12.5, color: '#a1a1a1' }}>
                    Build a team with a leader and unlimited members, then hand work off
                    between them from one shared chat.
                  </p>
                </div>
              </div>
              <div
                style={{
                  padding: 14,
                  borderRadius: 8,
                  border: '1px solid #1f1f1f',
                  fontSize: 12.5,
                  color: '#a1a1a1',
                  lineHeight: 1.55,
                }}
              >
                Each leader and member runs on the same LLM provider as your main agent with
                every tool available. Chats are stored in SQLite, use the context agent for
                compaction, and keep a separate history per participant.
              </div>
              <div>
                <button type="button" className="btn-primary inline-center" onClick={startCreate}>
                  <Plus size={13} />
                  Create Multi-Agent Team
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
};