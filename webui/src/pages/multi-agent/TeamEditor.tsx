import React, { useRef, useState } from 'react';
import { X, Upload, Plus, Trash2, Check, Image as ImageIcon, Loader2 } from 'lucide-react';
import {
  AgentLogo,
} from './AgentLogo';
import {
  DEFAULT_LOGO,
  MAX_LOGO_FILE_BYTES,
  readFileAsDataUrl,
  type ToolOption,
} from './types';

export interface TeamDraftAgent {
  id?: string;
  role: 'leader' | 'member';
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  logoDataUrl?: string;
  logoPreview: string;
  useDefaultLogo: boolean;
}

export interface TeamDraft {
  id?: string;
  name: string;
  description: string;
  agentToAgent: boolean;
  logoDataUrl?: string;
  logoPreview: string;
  useDefaultLogo: boolean;
  leader: TeamDraftAgent;
  members: TeamDraftAgent[];
}

export function emptyAgent(role: 'leader' | 'member', allTools: string[]): TeamDraftAgent {
  return {
    role,
    name: '',
    description: '',
    systemPrompt: '',
    tools: allTools,
    logoPreview: DEFAULT_LOGO,
    useDefaultLogo: true,
  };
}

interface TeamEditorProps {
  draft: TeamDraft;
  allTools: ToolOption[];
  busy: boolean;
  error: string;
  onChange: (next: TeamDraft) => void;
  onClose: () => void;
  onSave: () => void;
}

const AgentLogoEditor: React.FC<{
  value: string;
  onPick: () => void;
  onDefault: () => void;
}> = ({ value, onPick, onDefault }) => (
  <div className="ma-logo-editor">
    <AgentLogo src={value} size={64} radius={14} />
    <div className="ma-logo-editor-actions">
      <button type="button" className="btn-secondary inline-center ma-mini-btn" onClick={onPick}>
        <Upload size={12} />
        Upload
      </button>
      <button
        type="button"
        className="btn-secondary inline-center ma-mini-btn"
        onClick={onDefault}
      >
        <ImageIcon size={12} />
        Default
      </button>
    </div>
  </div>
);

const ToolsPicker: React.FC<{
  tools: string[];
  allTools: ToolOption[];
  onToggle: (name: string) => void;
  onAll: () => void;
  onNone: () => void;
}> = ({ tools, allTools, onToggle, onAll, onNone }) => {
  const [filter, setFilter] = useState('');
  const filtered = allTools.filter(
    (t) =>
      !filter.trim() ||
      t.name.toLowerCase().includes(filter.toLowerCase()) ||
      t.description.toLowerCase().includes(filter.toLowerCase())
  );
  return (
    <div className="ma-tools-picker">
      <div className="ma-tools-picker-head">
        <span className="field-label" style={{ margin: 0 }}>
          Tools ({tools.length} of {allTools.length})
        </span>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            className="input-field ma-mini-input"
            placeholder="Filter tools..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <button type="button" className="btn-secondary ma-mini-btn" onClick={onAll}>
            All
          </button>
          <button type="button" className="btn-secondary ma-mini-btn" onClick={onNone}>
            None
          </button>
        </div>
      </div>
      <div className="ma-tools-list">
        {filtered.map((tool) => {
          const checked = tools.includes(tool.name);
          return (
            <button
              key={tool.name}
              type="button"
              title={tool.description}
              onClick={() => onToggle(tool.name)}
              className={`ma-tool-chip ${checked ? 'is-on' : ''}`}
            >
              {checked && <Check size={11} />}
              <span>{tool.name}</span>
            </button>
          );
        })}
        {filtered.length === 0 && <span className="ma-empty-hint">No tools match.</span>}
      </div>
    </div>
  );
};

/**
 * Create / edit a multi-agent team: team name + description + logo, the Team Leader
 * (name, description, system prompt, logo), and any number of team members (same fields).
 */
export const TeamEditor: React.FC<TeamEditorProps> = ({
  draft,
  allTools,
  busy,
  error,
  onChange,
  onClose,
  onSave,
}) => {
  const teamLogoRef = useRef<HTMLInputElement | null>(null);

  const allToolNames = allTools.map((t) => t.name);

  const update = (patch: Partial<TeamDraft>) => onChange({ ...draft, ...patch });

  const handleLogo = async (
    file: File | undefined,
    apply: (dataUrl: string) => void
  ) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return;
    if (file.size > MAX_LOGO_FILE_BYTES) return;
    const dataUrl = await readFileAsDataUrl(file);
    apply(dataUrl);
  };

  const updateLeader = (patch: Partial<TeamDraftAgent>) =>
    update({ leader: { ...draft.leader, ...patch } });

  const updateMember = (idx: number, patch: Partial<TeamDraftAgent>) =>
    update({
      members: draft.members.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
    });

  const addMember = () =>
    update({ members: [...draft.members, emptyAgent('member', allToolNames)] });

  const removeMember = (idx: number) =>
    update({ members: draft.members.filter((_, i) => i !== idx) });

  const toggleTool = (list: string[], name: string) =>
    list.includes(name) ? list.filter((t) => t !== name) : [...list, name];

  const renderAgentEditor = (
    agent: TeamDraftAgent,
    opts: {
      title: string;
      badge?: string;
      onChange: (patch: Partial<TeamDraftAgent>) => void;
      onRemove?: () => void;
    }
  ) => {
    const logoRef = React.createRef<HTMLInputElement>();
    return (
      <div className="ma-agent-editor">
        <div className="ma-agent-editor-head">
          <span className="ma-agent-editor-title">
            {opts.title}
            {opts.badge && <span className="ma-badge">{opts.badge}</span>}
          </span>
          {opts.onRemove && (
            <button
              type="button"
              className="icon-btn"
              title="Remove member"
              onClick={opts.onRemove}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>

        <div className="ma-agent-editor-body">
          <div className="ma-agent-editor-logo">
            <AgentLogoEditor
              value={agent.logoPreview}
              onPick={() => logoRef.current?.click()}
              onDefault={() =>
                opts.onChange({
                  logoDataUrl: undefined,
                  logoPreview: DEFAULT_LOGO,
                  useDefaultLogo: true,
                })
              }
            />
            <input
              ref={logoRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
              style={{ display: 'none' }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void handleLogo(file, (dataUrl) =>
                  opts.onChange({
                    logoDataUrl: dataUrl,
                    logoPreview: dataUrl,
                    useDefaultLogo: false,
                  })
                );
              }}
            />
          </div>

          <div className="ma-agent-editor-fields">
            <div className="form-grid-2">
              <div>
                <label className="field-label">Name</label>
                <input
                  className="input-field"
                  placeholder={agent.role === 'leader' ? 'e.g. Coordinator' : 'e.g. Researcher'}
                  value={agent.name}
                  onChange={(e) => opts.onChange({ name: e.target.value })}
                />
              </div>
              <div>
                <label className="field-label">Description</label>
                <input
                  className="input-field"
                  placeholder="What this agent is responsible for..."
                  value={agent.description}
                  onChange={(e) => opts.onChange({ description: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className="field-label">System Prompt</label>
              <textarea
                rows={3}
                className="input-field ma-mono"
                placeholder="Role, workflow, constraints, and output expectations..."
                value={agent.systemPrompt}
                onChange={(e) => opts.onChange({ systemPrompt: e.target.value })}
              />
            </div>
            <ToolsPicker
              tools={agent.tools}
              allTools={allTools}
              onToggle={(name) => opts.onChange({ tools: toggleTool(agent.tools, name) })}
              onAll={() => opts.onChange({ tools: allToolNames })}
              onNone={() => opts.onChange({ tools: [] })}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="workspace-modal ma-editor-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="workspace-modal-title">
          <span>{draft.id ? 'Edit Multi-Agent Team' : 'Create Multi-Agent Team'}</span>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        {error && <div className="ma-error-banner">{error}</div>}

        <div className="ma-editor-scroll">
          {/* Team identity */}
          <div className="ma-team-identity">
            <div className="ma-logo-editor">
              <AgentLogo src={draft.logoPreview} size={64} radius={14} />
              <div className="ma-logo-editor-actions">
                <button
                  type="button"
                  className="btn-secondary inline-center ma-mini-btn"
                  onClick={() => teamLogoRef.current?.click()}
                >
                  <Upload size={12} />
                  Upload
                </button>
                <button
                  type="button"
                  className="btn-secondary inline-center ma-mini-btn"
                  onClick={() =>
                    update({
                      logoDataUrl: undefined,
                      logoPreview: DEFAULT_LOGO,
                      useDefaultLogo: true,
                    })
                  }
                >
                  <ImageIcon size={12} />
                  Default
                </button>
              </div>
              <input
                ref={teamLogoRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handleLogo(file, (dataUrl) =>
                    update({ logoDataUrl: dataUrl, logoPreview: dataUrl, useDefaultLogo: false })
                  );
                }}
              />
            </div>
            <div className="ma-team-identity-fields">
              <div>
                <label className="field-label">Team Name</label>
                <input
                  className="input-field"
                  placeholder="e.g. Product Launch Squad"
                  value={draft.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
              </div>
              <div>
                <label className="field-label">Team Description</label>
                <textarea
                  rows={2}
                  className="input-field"
                  placeholder="What this team is for and how it should collaborate..."
                  value={draft.description}
                  onChange={(e) => update({ description: e.target.value })}
                />
              </div>
              <label className="mcp-toggle-row ma-a2a-row">
                <span>
                  <span className="mcp-toggle-label">Agent-to-Agent Communication</span>
                  <span className="mcp-toggle-hint">
                    Allow members to message peers. Requires the global toggle in Settings →
                    Multi-Agent.
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.agentToAgent}
                  className={`mcp-switch ${draft.agentToAgent ? 'is-on' : ''}`}
                  onClick={() => update({ agentToAgent: !draft.agentToAgent })}
                >
                  <span className="mcp-switch-knob" />
                </button>
              </label>
            </div>
          </div>

          {/* Leader */}
          <div className="ma-section-label">Team Leader</div>
          {renderAgentEditor(draft.leader, {
            title: 'Leader',
            badge: 'Required',
            onChange: updateLeader,
          })}

          {/* Members */}
          <div className="ma-section-label ma-section-label-row">
            <span>Team Members ({draft.members.length})</span>
            <button
              type="button"
              className="btn-secondary inline-center ma-mini-btn"
              onClick={addMember}
            >
              <Plus size={12} />
              Add Team Member
            </button>
          </div>

          {draft.members.length === 0 && (
            <div className="ma-empty-hint ma-members-empty">
              No members yet. Add as many team members as you need — there is no limit.
            </div>
          )}

          {draft.members.map((member, idx) => (
            <div key={idx}>
              {renderAgentEditor(member, {
                title: `Member ${idx + 1}`,
                onChange: (patch) => updateMember(idx, patch),
                onRemove: () => removeMember(idx),
              })}
            </div>
          ))}
        </div>

        <div className="workspace-footer">
          <span />
          <div className="workspace-footer-buttons">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary inline-center"
              disabled={busy}
              onClick={onSave}
              style={{ opacity: busy ? 0.7 : 1 }}
            >
              {busy ? <Loader2 size={13} className="spin" /> : null}
              {draft.id ? 'Save Changes' : 'Create Team'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};