import React, { useEffect, useState } from 'react';
import { Brain, Loader2, ShieldCheck } from 'lucide-react';

export interface MemoryAgentSettingsData {
  enabled: boolean;
  intervalMinutes: number;
}

interface MemoryAgentSettingsLimits {
  minMinutes: number;
  maxMinutes: number;
  defaultMinutes: number;
}

const DEFAULT_SETTINGS: MemoryAgentSettingsData = { enabled: true, intervalMinutes: 15 };
const DEFAULT_LIMITS: MemoryAgentSettingsLimits = {
  minMinutes: 1,
  maxMinutes: 1440,
  defaultMinutes: 15,
};

function normalizeSettings(raw: any): MemoryAgentSettingsData {
  const parsedInterval = Number(raw?.intervalMinutes);
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_SETTINGS.enabled,
    intervalMinutes: Number.isFinite(parsedInterval)
      ? Math.max(DEFAULT_LIMITS.minMinutes, Math.round(parsedInterval))
      : DEFAULT_SETTINGS.intervalMinutes,
  };
}

/**
 * Settings → Memory pane.
 * Lazy-loaded on demand (`React.lazy` + `Suspense` + pointer hover preload) so the
 * Settings popup bundle stays lightweight until opened.
 */
export const MemorySettings: React.FC = () => {
  const [settings, setSettings] = useState<MemoryAgentSettingsData>(DEFAULT_SETTINGS);
  const [limits, setLimits] = useState<MemoryAgentSettingsLimits>(DEFAULT_LIMITS);
  const [intervalInput, setIntervalInput] = useState(String(DEFAULT_SETTINGS.intervalMinutes));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await fetch('/api/memory-agent/settings');
        const data = await res.json();
        if (mounted && data?.ok) {
          if (data.limits) {
            setLimits({
              minMinutes: Number(data.limits.minMinutes) || DEFAULT_LIMITS.minMinutes,
              maxMinutes: Number(data.limits.maxMinutes) || DEFAULT_LIMITS.maxMinutes,
              defaultMinutes:
                Number(data.limits.defaultMinutes) || DEFAULT_LIMITS.defaultMinutes,
            });
          }
          const next = normalizeSettings(data.settings);
          setSettings(next);
          setIntervalInput(String(next.intervalMinutes));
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
    setTimeout(() => setStatusMsg(''), 4000);
  };

  const persist = async (
    next: MemoryAgentSettingsData,
    options?: { syncIntervalInput?: boolean }
  ) => {
    const previous = settings;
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
        const saved = normalizeSettings(data.settings);
        setSettings(saved);
        if (options?.syncIntervalInput) setIntervalInput(String(saved.intervalMinutes));
        if (data.limits) {
          setLimits({
            minMinutes: Number(data.limits.minMinutes) || DEFAULT_LIMITS.minMinutes,
            maxMinutes: Number(data.limits.maxMinutes) || DEFAULT_LIMITS.maxMinutes,
            defaultMinutes:
              Number(data.limits.defaultMinutes) || DEFAULT_LIMITS.defaultMinutes,
          });
        }
        window.dispatchEvent(
          new CustomEvent('mythgram:memory-agent-settings-updated', {
            detail: { settings: saved },
          })
        );
        flashStatus('Memory agent settings saved.');
      } else {
        setSettings(previous);
        if (options?.syncIntervalInput) {
          setIntervalInput(String(previous.intervalMinutes));
        }
        setStatusMsg(data?.error || 'Failed to save memory agent settings.');
      }
    } catch (err: any) {
      setSettings(previous);
      if (options?.syncIntervalInput) {
        setIntervalInput(String(previous.intervalMinutes));
      }
      setStatusMsg(err?.message || 'Failed to save memory agent settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveInterval = () => {
    const parsed = Number(intervalInput);
    if (
      !Number.isInteger(parsed) ||
      parsed < limits.minMinutes ||
      parsed > limits.maxMinutes
    ) {
      flashStatus(
        `Enter a whole number between ${limits.minMinutes} and ${limits.maxMinutes} minutes.`
      );
      return;
    }
    void persist({ ...settings, intervalMinutes: parsed }, { syncIntervalInput: true });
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
                A background agent that reads this chat's context after{' '}
                {settings.intervalMinutes} minutes without a new message and curates
                .mythgram/memory so the main agent evolves automatically.
              </div>
            </div>
          </div>
          <span className="ctx-mode-badge">{settings.enabled ? 'On' : 'Off'}</span>
        </div>

        <label className="mcp-toggle-row">
          <span>
            <span className="mcp-toggle-label">Enable memory agent</span>
            <span className="mcp-toggle-hint">
              When on, it runs automatically after {settings.intervalMinutes} minutes without
              new input. Every new message resets the countdown. It stays idle after a build
              until you write again.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enabled}
            disabled={saving}
            className={`mcp-switch ${settings.enabled ? 'is-on' : ''}`}
            onClick={() => void persist({ ...settings, enabled: !settings.enabled })}
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>

        <div className="memory-interval-card">
          <div className="memory-interval-info">
            <span className="mcp-toggle-label">Countdown length</span>
            <span className="mcp-toggle-hint">
              Minutes to wait after the latest message before building memory. Current:{' '}
              {settings.intervalMinutes} min. Allowed: {limits.minMinutes}–
              {limits.maxMinutes} minutes.
            </span>
          </div>
          <div className="memory-interval-control">
            <input
              type="number"
              className="memory-interval-input"
              min={limits.minMinutes}
              max={limits.maxMinutes}
              step={1}
              value={intervalInput}
              disabled={saving}
              aria-label="Memory agent countdown minutes"
              onChange={(e) => setIntervalInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveInterval();
                }
              }}
            />
            <span className="memory-interval-unit">min</span>
            <button
              type="button"
              className="btn-secondary"
              disabled={saving || Number(intervalInput) === settings.intervalMinutes}
              onClick={handleSaveInterval}
            >
              Save
            </button>
          </div>
        </div>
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
