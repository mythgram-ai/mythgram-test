import React, { useEffect, useState } from 'react';
import {
  Layers,
  Minimize2,
  Scissors,
  PowerOff,
  Check,
  Loader2,
  ShieldCheck,
  Bot,
  Sparkles,
  RotateCcw,
} from 'lucide-react';

export type ContextManagementMode = 'compact' | 'sliding' | 'off';

export interface ContextManagementSettingsData {
  mode: ContextManagementMode;
  enableSubAgents: boolean;
  sliding: {
    triggerPercent: number;
    removePercent: number;
    preserveMemory: boolean;
    preserveKnowledge: boolean;
  };
  compact: {
    triggerPercent: number;
    customInstructions: string;
    reasoningEffort: string;
    preserveUiHistory: boolean;
  };
}

const DEFAULT_SETTINGS: ContextManagementSettingsData = {
  mode: 'compact',
  enableSubAgents: true,
  sliding: {
    triggerPercent: 99,
    removePercent: 30,
    preserveMemory: true,
    preserveKnowledge: true,
  },
  compact: {
    triggerPercent: 90,
    customInstructions: '',
    reasoningEffort: 'inherit',
    preserveUiHistory: true,
  },
};

/**
 * Settings → Context pane.
 * Lazy-loaded on demand (`React.lazy` + `Suspense` + pointer hover preload)
 * so the Settings popup bundle stays lightweight until opened.
 */
export const ContextSettings: React.FC = () => {
  const [settings, setSettings] = useState<ContextManagementSettingsData>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await fetch('/api/context/settings');
        const data = await res.json();
        if (mounted && data?.ok && data?.settings) {
          setSettings(data.settings);
        }
      } catch {
        if (mounted) setStatusMsg('Could not load context settings.');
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

  const persistSettings = async (next: ContextManagementSettingsData) => {
    setSettings(next);
    setSaving(true);
    try {
      const res = await fetch('/api/context/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      const data = await res.json();
      if (data?.ok && data?.settings) {
        setSettings(data.settings);
        window.dispatchEvent(
          new CustomEvent('mythgram:context-settings-updated', {
            detail: { settings: data.settings },
          })
        );
        flashStatus('Context management settings saved.');
      } else {
        setStatusMsg(data?.error || 'Failed to save context settings.');
      }
    } catch (err: any) {
      setStatusMsg(err?.message || 'Failed to save context settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = () => {
    void persistSettings(DEFAULT_SETTINGS);
  };

  if (loading) {
    return (
      <div className="settings-pane-loading">
        <Loader2 size={18} className="spin" />
        <span>Loading context management settings…</span>
      </div>
    );
  }

  return (
    <div className="ctx-settings-pane">
      {/* Mode Selection Cards */}
      <div className="connectors-settings-card">
        <div className="connectors-settings-head">
          <Layers size={16} />
          <div>
            <h3>Active Context Management Method</h3>
            <p>
              When the active LLM context approaches the model&apos;s window limit, the running agent
              pauses execution, runs the selected context management engine, and automatically
              resumes execution. Context Compaction is enabled by default.
            </p>
          </div>
        </div>

        <div className="ctx-mode-grid">
          <button
            type="button"
            className={`ctx-mode-card ${settings.mode === 'compact' ? 'is-active' : ''}`}
            onClick={() => void persistSettings({ ...settings, mode: 'compact' })}
          >
            <div className="ctx-mode-card-top">
              <span className="ctx-mode-icon">
                <Minimize2 size={15} />
              </span>
              <span className="ctx-mode-badge">Default · Recommended</span>
              {settings.mode === 'compact' && <Check size={14} color="#22c55e" />}
            </div>
            <div className="ctx-mode-title">Context Compaction</div>
            <div className="ctx-mode-desc">
              At {settings.compact.triggerPercent}% capacity, pauses the agent and sends history to
              the Summary Agent (same LLM settings, no token budget cap). Replaces context with
              System Prompt + Pure Summary + Latest User Input.
            </div>
          </button>

          <button
            type="button"
            className={`ctx-mode-card ${settings.mode === 'sliding' ? 'is-active' : ''}`}
            onClick={() => void persistSettings({ ...settings, mode: 'sliding' })}
          >
            <div className="ctx-mode-card-top">
              <span className="ctx-mode-icon">
                <Scissors size={15} />
              </span>
              <span className="ctx-mode-badge">Fast Pruning</span>
              {settings.mode === 'sliding' && <Check size={14} color="#22c55e" />}
            </div>
            <div className="ctx-mode-title">Sliding Window</div>
            <div className="ctx-mode-desc">
              At {settings.sliding.triggerPercent}% capacity, pauses the agent and removes{' '}
              {settings.sliding.removePercent}% oldest context while keeping System Prompt, Memory,
              Knowledge, and Latest User Input untouched.
            </div>
          </button>

          <button
            type="button"
            className={`ctx-mode-card ${settings.mode === 'off' ? 'is-active' : ''}`}
            onClick={() => void persistSettings({ ...settings, mode: 'off' })}
          >
            <div className="ctx-mode-card-top">
              <span className="ctx-mode-icon">
                <PowerOff size={15} />
              </span>
              <span className="ctx-mode-badge">Manual Only</span>
              {settings.mode === 'off' && <Check size={14} color="#22c55e" />}
            </div>
            <div className="ctx-mode-title">Disabled</div>
            <div className="ctx-mode-desc">
              Never auto-compact or prune context automatically. You can still trigger compaction or
              sliding window manually from the Chat topbar.
            </div>
          </button>
        </div>
      </div>

      {/* Shared Sub-Agent Toggle */}
      <div className="connectors-settings-card">
        <div className="connectors-settings-head">
          <Bot size={16} />
          <div>
            <h3>Shared Multi-Agent Context Engine</h3>
            <p>
              Share the exact same context management method and rules across all autonomous
              sub-agents spawned via <code>call_sub_agent</code>.
            </p>
          </div>
        </div>

        <label className="mcp-toggle-row">
          <span>
            <span className="mcp-toggle-label">Enable Context Management for Sub-Agents</span>
            <span className="mcp-toggle-hint">
              When a sub-agent reaches the configured context limit, it pauses, runs the active
              context method, and resumes its task seamlessly.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.enableSubAgents}
            className={`mcp-switch ${settings.enableSubAgents ? 'is-on' : ''}`}
            onClick={() =>
              void persistSettings({
                ...settings,
                enableSubAgents: !settings.enableSubAgents,
              })
            }
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>
      </div>

      {/* Context Compaction Settings */}
      <div className="connectors-settings-card">
        <div className="connectors-settings-head">
          <Sparkles size={16} />
          <div>
            <h3>Context Compaction Configuration</h3>
            <p>
              Summary agent (<code>src/context/compact/agent.ts</code>) uses the user&apos;s active
              LLM provider &amp; model with <strong>unlimited token budget</strong>. Reasoning is
              streamed in a separate block; final output is strictly the summary.
            </p>
          </div>
        </div>

        <div className="form-grid-2" style={{ marginTop: 10 }}>
          <div>
            <label className="field-label">
              Compaction Trigger Threshold ({settings.compact.triggerPercent}% of Context Window)
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="range"
                min={10}
                max={100}
                step={1}
                value={settings.compact.triggerPercent}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    compact: {
                      ...prev.compact,
                      triggerPercent: Number(e.target.value),
                    },
                  }))
                }
                onMouseUp={() => void persistSettings(settings)}
                onTouchEnd={() => void persistSettings(settings)}
                style={{ flex: 1 }}
              />
              <input
                type="number"
                className="input-field"
                min={10}
                max={100}
                style={{ width: 74 }}
                value={settings.compact.triggerPercent}
                onChange={(e) => {
                  const val = Math.min(100, Math.max(10, Number(e.target.value) || 90));
                  void persistSettings({
                    ...settings,
                    compact: { ...settings.compact, triggerPercent: val },
                  });
                }}
              />
            </div>
          </div>

          <div>
            <label className="field-label">Summary Agent Reasoning Effort</label>
            <select
              className="input-field"
              value={settings.compact.reasoningEffort}
              onChange={(e) =>
                void persistSettings({
                  ...settings,
                  compact: {
                    ...settings.compact,
                    reasoningEffort: e.target.value,
                  },
                })
              }
            >
              <option value="inherit">Inherit from Main Agent (Default)</option>
              <option value="default">Provider Default</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </div>
        </div>

        <div style={{ marginTop: 10 }}>
          <label className="field-label">
            Custom Summary Focus Instructions (Optional — no token limit applied)
          </label>
          <textarea
            className="input-field"
            rows={2}
            placeholder="e.g. Always preserve exact SQL schemas, API route signatures, and test failure stack traces..."
            value={settings.compact.customInstructions}
            onChange={(e) =>
              setSettings((prev) => ({
                ...prev,
                compact: {
                  ...prev.compact,
                  customInstructions: e.target.value,
                },
              }))
            }
            onBlur={() => void persistSettings(settings)}
            style={{ resize: 'vertical', fontFamily: 'inherit' }}
          />
        </div>

        <label className="mcp-toggle-row" style={{ marginTop: 8 }}>
          <span>
            <span className="mcp-toggle-label">Keep Full Scrollback in Chat UI</span>
            <span className="mcp-toggle-hint">
              Replaces the LLM&apos;s context with [System Prompt + Summary + Latest User Input] while
              keeping historical messages visible in your browser chat view.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.compact.preserveUiHistory}
            className={`mcp-switch ${settings.compact.preserveUiHistory ? 'is-on' : ''}`}
            onClick={() =>
              void persistSettings({
                ...settings,
                compact: {
                  ...settings.compact,
                  preserveUiHistory: !settings.compact.preserveUiHistory,
                },
              })
            }
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>

        <div className="ctx-protected-pill-row">
          <ShieldCheck size={13} color="#22c55e" />
          <span>
            Untouched during Compaction: <strong>System Prompt</strong> &amp;{' '}
            <strong>Latest User Input</strong> · Summary Budget: <strong>Unlimited</strong>
          </span>
        </div>
      </div>

      {/* Sliding Window Settings */}
      <div className="connectors-settings-card">
        <div className="connectors-settings-head">
          <Scissors size={16} />
          <div>
            <h3>Sliding Window Configuration</h3>
            <p>
              Engine (<code>src/context/sliding</code>) removes oldest conversational turns when
              reaching the limit while guaranteeing protected blocks are never deleted.
            </p>
          </div>
        </div>

        <div className="form-grid-2" style={{ marginTop: 10 }}>
          <div>
            <label className="field-label">
              Trigger Limit ({settings.sliding.triggerPercent}% of Context Window)
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="range"
                min={10}
                max={100}
                step={1}
                value={settings.sliding.triggerPercent}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    sliding: {
                      ...prev.sliding,
                      triggerPercent: Number(e.target.value),
                    },
                  }))
                }
                onMouseUp={() => void persistSettings(settings)}
                onTouchEnd={() => void persistSettings(settings)}
                style={{ flex: 1 }}
              />
              <input
                type="number"
                className="input-field"
                min={10}
                max={100}
                style={{ width: 74 }}
                value={settings.sliding.triggerPercent}
                onChange={(e) => {
                  const val = Math.min(100, Math.max(10, Number(e.target.value) || 99));
                  void persistSettings({
                    ...settings,
                    sliding: { ...settings.sliding, triggerPercent: val },
                  });
                }}
              />
            </div>
          </div>

          <div>
            <label className="field-label">
              Old Context Removal Ratio ({settings.sliding.removePercent}% removed)
            </label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="range"
                min={5}
                max={85}
                step={5}
                value={settings.sliding.removePercent}
                onChange={(e) =>
                  setSettings((prev) => ({
                    ...prev,
                    sliding: {
                      ...prev.sliding,
                      removePercent: Number(e.target.value),
                    },
                  }))
                }
                onMouseUp={() => void persistSettings(settings)}
                onTouchEnd={() => void persistSettings(settings)}
                style={{ flex: 1 }}
              />
              <input
                type="number"
                className="input-field"
                min={5}
                max={85}
                style={{ width: 74 }}
                value={settings.sliding.removePercent}
                onChange={(e) => {
                  const val = Math.min(85, Math.max(5, Number(e.target.value) || 30));
                  void persistSettings({
                    ...settings,
                    sliding: { ...settings.sliding, removePercent: val },
                  });
                }}
              />
            </div>
          </div>
        </div>

        <label className="mcp-toggle-row" style={{ marginTop: 8 }}>
          <span>
            <span className="mcp-toggle-label">Protect Persistent Memory Context</span>
            <span className="mcp-toggle-hint">
              Never prune <code>memory_search</code> calls or <code>.mythgram/memory</code> file
              reads.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.sliding.preserveMemory}
            className={`mcp-switch ${settings.sliding.preserveMemory ? 'is-on' : ''}`}
            onClick={() =>
              void persistSettings({
                ...settings,
                sliding: {
                  ...settings.sliding,
                  preserveMemory: !settings.sliding.preserveMemory,
                },
              })
            }
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>

        <label className="mcp-toggle-row">
          <span>
            <span className="mcp-toggle-label">Protect Knowledge Base Context</span>
            <span className="mcp-toggle-hint">
              Never prune <code>knowledge_search</code> calls or <code>.mythgram/knowledge</code>{' '}
              file reads.
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.sliding.preserveKnowledge}
            className={`mcp-switch ${settings.sliding.preserveKnowledge ? 'is-on' : ''}`}
            onClick={() =>
              void persistSettings({
                ...settings,
                sliding: {
                  ...settings.sliding,
                  preserveKnowledge: !settings.sliding.preserveKnowledge,
                },
              })
            }
          >
            <span className="mcp-switch-knob" />
          </button>
        </label>

        <div className="ctx-protected-pill-row">
          <ShieldCheck size={13} color="#22c55e" />
          <span>
            Untouched during Sliding Window: <strong>System Prompt</strong>, <strong>Memory</strong>
            , <strong>Knowledge</strong> &amp; <strong>Latest User Input</strong>
          </span>
        </div>
      </div>

      {/* Footer Actions */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          paddingTop: 4,
        }}
      >
        <span className="settings-status">
          {saving ? 'Saving changes…' : statusMsg}
        </span>
        <button
          type="button"
          className="btn-secondary inline-center"
          onClick={handleResetDefaults}
          disabled={saving}
        >
          <RotateCcw size={13} />
          <span>Restore Defaults (Compaction 90% / Sliding 99%)</span>
        </button>
      </div>
    </div>
  );
};
