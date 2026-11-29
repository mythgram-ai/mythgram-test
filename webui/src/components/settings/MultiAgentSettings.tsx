import React, { useEffect, useState } from 'react';
import { Users, Check } from 'lucide-react';
import { fetchMultiAgentSettings, updateMultiAgentSettings } from '../../lib/multiAgentApi';

export const MultiAgentSettings: React.FC = () => {
  const [agentToAgent, setAgentToAgent] = useState(false);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchMultiAgentSettings().then((s: { agentToAgent: boolean }) => {
      if (!cancelled) {
        setAgentToAgent(Boolean(s.agentToAgent));
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = async () => {
    if (saving) return;
    const next = !agentToAgent;
    setSaving(true);
    setAgentToAgent(next);
    try {
      const s = await updateMultiAgentSettings({ agentToAgent: next });
      setAgentToAgent(Boolean(s.agentToAgent));
      setStatus(next ? 'Agent-to-agent messaging enabled.' : 'Agent-to-agent messaging disabled.');
      window.dispatchEvent(
        new CustomEvent('mythgram:multi-agent-settings-updated', {
          detail: { settings: s },
        })
      );
    } catch {
      setAgentToAgent(!next);
      setStatus('Could not save. Try again.');
    } finally {
      setSaving(false);
      window.setTimeout(() => setStatus(null), 3500);
    }
  };

  if (loading) {
    return (
      <div className="settings-pane-loading">
        <div className="spinner" />
        <span>Loading multi-agent settings…</span>
      </div>
    );
  }

  return (
    <div className="ma-settings-pane">
      <div className="ma-settings-card">
        <div className="ma-settings-head">
          <Users size={16} />
          <div>
            <h3>Multi-Agent Teams</h3>
            <p>
              Multi-agent teams pair a team leader with specialist members that hand off work to
              each other. Configure how agents communicate here.
            </p>
          </div>
        </div>

        <label className="mcp-toggle-row">
          <span>
            <span className="mcp-toggle-label">Agent-to-agent messaging</span>
            <span className="mcp-toggle-hint">
              Off by default. When enabled, team members can message each other directly with{' '}
              <code>send_message_to_team</code> in addition to reporting to their leader.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={agentToAgent}
            className={`mcp-switch ${agentToAgent ? 'is-on' : ''}`}
            onClick={toggle}
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>

        {status && (
          <div className="ma-settings-status">
            <Check size={13} />
            <span>{status}</span>
          </div>
        )}
      </div>

      <div className="ma-settings-card">
        <h3>How teams work</h3>
        <ul className="ma-settings-list">
          <li>
            <strong>Team leader</strong> — owns the user conversation, delegates tasks with{' '}
            <code>delegate_task_or_send_message</code>, and monitors members with{' '}
            <code>get_team_members_status</code>.
          </li>
          <li>
            <strong>Team members</strong> — receive tasks, do the work with the full toolset, and
            report back with <code>message_team_leader</code>.
          </li>
          <li>
            <strong>Queueing</strong> — if the leader is busy when a member reports, the report is
            queued and delivered to the leader together with everything else waiting once it is free.
          </li>
          <li>
            Members and leaders are persistent agents (not temporary sub-agents) and use the same
            LLM provider as your main agent.
          </li>
        </ul>
      </div>
    </div>
  );
};