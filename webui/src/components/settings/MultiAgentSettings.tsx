import React, { useEffect, useState } from 'react';
import { Network, Loader2, Check, Users } from 'lucide-react';

interface MultiAgentSettingsData {
  agentToAgentEnabled: boolean;
}

/**
 * Settings → Multi-Agent pane (lazy-loaded on demand).
 * Contains exactly one option: Agent-to-Agent Communication (disabled by default).
 */
export const MultiAgentSettings: React.FC = () => {
  const [settings, setSettings] = useState<MultiAgentSettingsData>({
    agentToAgentEnabled: false,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await fetch('/api/multi-agent/settings');
        const data = await res.json();
        if (mounted && data?.ok) {
          setSettings({ agentToAgentEnabled: Boolean(data.agentToAgentEnabled) });
        }
      } catch {
        if (mounted) setStatusMsg('Could not load multi-agent settings.');
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const persist = async (next: MultiAgentSettingsData) => {
    setSettings(next);
    setSaving(true);
    try {
      const res = await fetch('/api/multi-agent/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const data = await res.json();
      if (data?.ok) {
        setSettings({ agentToAgentEnabled: Boolean(data.agentToAgentEnabled) });
        window.dispatchEvent(
          new CustomEvent('mythgram:multi-agent-settings-updated', {
            detail: { settings: data },
          })
        );
        setStatusMsg('Saved.');
        setTimeout(() => setStatusMsg(''), 3000);
      } else {
        setStatusMsg(data?.error || 'Failed to save.');
      }
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to save.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="settings-pane-loading">
        <Loader2 size={18} className="spin" />
        <span>Loading multi-agent settings...</span>
      </div>
    );
  }

  return (
    <div className="ctx-settings-pane">
      <div className="connectors-settings-card">
        <div className="connectors-settings-head">
          <Network size={16} />
          <div>
            <h3>Agent-to-Agent Communication</h3>
            <p>
              Allow agents inside a multi-agent team to message each other directly through the{' '}
              <code>send_message_to_team</code> tool. When disabled (default), team members can
              only report to the team leader, and the leader can only delegate to members.
            </p>
          </div>
        </div>

        <label className="mcp-toggle-row">
          <span>
            <span className="mcp-toggle-label">Enable Agent-to-Agent Communication</span>
            <span className="mcp-toggle-hint">
              Adds the peer messaging tool to team leaders and members. A team must also opt in
              on its own configuration for the tool to appear.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.agentToAgentEnabled}
            className={`mcp-switch ${settings.agentToAgentEnabled ? 'is-on' : ''}`}
            onClick={() =>
              void persist({ agentToAgentEnabled: !settings.agentToAgentEnabled })
            }
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>

        <div className="ctx-protected-pill-row">
          {settings.agentToAgentEnabled ? <Check size={13} color="#22c55e" /> : <Users size={13} />}
          <span>
            Status: <strong>{settings.agentToAgentEnabled ? 'Enabled' : 'Disabled (default)'}</strong>
          </span>
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          paddingTop: 4,
        }}
      >
        <span className="settings-status">{saving ? 'Saving changes...' : statusMsg}</span>
      </div>
    </div>
  );
};