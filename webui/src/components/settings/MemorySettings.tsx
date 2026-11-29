import React, { useEffect, useState } from 'react';
import { Brain, Loader2, ShieldCheck } from 'lucide-react';

export interface MemoryAgentSettingsData {
  enabled: boolean;
}

const DEFAULT_SETTINGS: MemoryAgentSettingsData = { enabled: true };

/**
 * Settings → Memory pane.
 * Lazy-loaded on demand (`React.lazy` + `Suspense` + pointer hover preload) so the
 * Settings popup bundle stays lightweight until opened.
 */
export const MemorySettings: React.FC = () => {
  const [settings, setSettings] = useState<MemoryAgentSettingsData>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await fetch('/api/memory-agent/settings');
        const data = await res.json();
        if (mounted && data?.ok && data?.settings) {
          setSettings({ enabled: Boolean(data.settings.enabled) });
        }
      } catch {
        if (mounted) setStatusMsg('Could not load memory agent settings.');
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const flashStatus = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(''), 3200);
  };

  const persist = async (next: MemoryAgentSettingsData) => {
    setSettings(next);
    setSaving(true);
    try {
      const res = await fetch('/api/memory-agent/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const data = await res.json();
      if (data?.ok && data?.settings) {
        setSettings({ enabled: Boolean(data.settings.enabled) });
        window.dispatchEvent(
          new CustomEvent('mythgram:memory-agent-settings-updated', {
            detail: { settings: data.settings },
          })
        );
        flashStatus('Memory agent settings saved.');
      } else {
        setStatusMsg(data?.error || 'Failed to save memory agent settings.');
      }
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to save memory agent settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="settings-pane-loading">
        <Loader2 size={18} className="spin" />
        <span>Loading memory agent settings…</span>
      </div>
    );
  }

  return (
    <div className="ctx-settings-pane">
      <div className="ctx-mode-card is-active" style={{ cursor: 'default' }}>
        <div className="ctx-mode-card-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="ctx-mode-icon">
              <Brain size={14} />
            </div>
            <div>
              <div className="ctx-mode-title">Memory Agent</div>
              <div className="ctx-mode-desc">
                A background agent that reads this chat's context after 15 minutes without a
                new message and curates .mythgram/memory so the main agent evolves
                automatically.
              </div>
            </div>
          </div>
          <span className="ctx-mode-badge">{settings.enabled ? 'On' : 'Off'}</span>
        </div>

        <label className="mcp-toggle-row">
          <span>
            <span className="mcp-toggle-label">Enable memory agent</span>
            <span className="mcp-toggle-hint">
              When on, it runs automatically after 15 minutes without new input. Every new
              message resets the countdown. It stays idle after a build until you write again.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            disabled={saving}
            className={`mcp-switch ${settings.enabled ? 'is-on' : ''}`}
            onClick={() => void persist({ enabled: !settings.enabled })}
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>
      </div>

      <div className="ctx-protected-pill-row">
        <ShieldCheck size={14} />
        <span>
          The memory agent uses the same provider, model, and reasoning settings as the main
          agent. It only edits files inside .mythgram/memory and never stores secrets.
        </span>
      </div>

      {statusMsg && <div className="connectors-settings-status">{statusMsg}</div>}
    </div>
  );
};
