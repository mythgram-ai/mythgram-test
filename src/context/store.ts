import { db } from '../db/index.js';
import {
  ContextAgentScope,
  ContextManagementMode,
  ContextManagementSettings,
  ContextRunRecord,
  ContextStreamEvent,
  DEFAULT_CONTEXT_SETTINGS,
  OpenAIChatMessage,
} from './types.js';

const SETTINGS_KEY = 'context_management_settings';
const CONTEXT_RUNS_KEY_PREFIX = 'context_runs_';
const SESSION_CONTEXT_STATE_PREFIX = 'context_state_';

export interface ActiveContextState {
  targetId: string;
  sessionId: string;
  mode: ContextManagementMode;
  /** Message IDs removed by sliding window or compaction so LLM context omits them while UI history can still keep them if preserveUiHistory=true */
  excludedMessageIds: string[];
  /** Active compacted summary block injected right after system prompt & before latest user input (or remaining messages) */
  compactedSummary?: {
    runId: string;
    summary: string;
    tokens: number;
    createdAt: number;
  } | null;
  updatedAt: number;
}

type ContextSubscriber = (event: ContextStreamEvent) => void;

class ContextEventBus {
  private sessionSubscribers = new Map<string, Set<ContextSubscriber>>();
  private globalSubscribers = new Set<ContextSubscriber>();

  public subscribeSession(sessionId: string, cb: ContextSubscriber): () => void {
    let set = this.sessionSubscribers.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionSubscribers.set(sessionId, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) {
        this.sessionSubscribers.delete(sessionId);
      }
    };
  }

  public subscribeAll(cb: ContextSubscriber): () => void {
    this.globalSubscribers.add(cb);
    return () => {
      this.globalSubscribers.delete(cb);
    };
  }

  public emit(event: ContextStreamEvent): void {
    const set = this.sessionSubscribers.get(event.sessionId);
    if (set) {
      for (const cb of set) {
        try {
          cb(event);
        } catch {
          // ignore subscriber errors
        }
      }
    }
    if (event.targetId && event.targetId !== event.sessionId) {
      const targetSet = this.sessionSubscribers.get(event.targetId);
      if (targetSet) {
        for (const cb of targetSet) {
          try {
            cb(event);
          } catch {
            // ignore
          }
        }
      }
    }
    for (const cb of this.globalSubscribers) {
      try {
        cb(event);
      } catch {
        // ignore
      }
    }
  }
}

export const contextEvents = new ContextEventBus();

// Live in-memory map of currently running / recent ContextRunRecords for zero-latency streaming replay
const liveRunsById = new Map<string, ContextRunRecord>();
const sessionRunIds = new Map<string, string[]>();
const pausedTargets = new Map<
  string,
  {
    targetId: string;
    sessionId: string;
    scope: ContextAgentScope;
    agentName: string;
    method: 'compact' | 'sliding';
    runId: string;
    pausedAt: number;
  }
>();

function clamp(val: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, val));
}

export function normalizeContextSettings(
  raw: Partial<ContextManagementSettings> | any
): ContextManagementSettings {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_CONTEXT_SETTINGS);
  }

  const mode: ContextManagementMode =
    raw.mode === 'sliding' || raw.mode === 'off' || raw.mode === 'compact'
      ? raw.mode
      : DEFAULT_CONTEXT_SETTINGS.mode;

  const enableSubAgents =
    typeof raw.enableSubAgents === 'boolean'
      ? raw.enableSubAgents
      : DEFAULT_CONTEXT_SETTINGS.enableSubAgents;

  const slidingRaw = raw.sliding && typeof raw.sliding === 'object' ? raw.sliding : {};
  const compactRaw = raw.compact && typeof raw.compact === 'object' ? raw.compact : {};

  return {
    mode,
    enableSubAgents,
    sliding: {
      triggerPercent: clamp(
        Number(slidingRaw.triggerPercent),
        5,
        100,
        DEFAULT_CONTEXT_SETTINGS.sliding.triggerPercent
      ),
      removePercent: clamp(
        Number(slidingRaw.removePercent),
        5,
        90,
        DEFAULT_CONTEXT_SETTINGS.sliding.removePercent
      ),
      preserveMemory:
        typeof slidingRaw.preserveMemory === 'boolean'
          ? slidingRaw.preserveMemory
          : DEFAULT_CONTEXT_SETTINGS.sliding.preserveMemory,
      preserveKnowledge:
        typeof slidingRaw.preserveKnowledge === 'boolean'
          ? slidingRaw.preserveKnowledge
          : DEFAULT_CONTEXT_SETTINGS.sliding.preserveKnowledge,
    },
    compact: {
      triggerPercent: clamp(
        Number(compactRaw.triggerPercent),
        5,
        100,
        DEFAULT_CONTEXT_SETTINGS.compact.triggerPercent
      ),
      customInstructions:
        typeof compactRaw.customInstructions === 'string'
          ? compactRaw.customInstructions
          : DEFAULT_CONTEXT_SETTINGS.compact.customInstructions,
      reasoningEffort:
        typeof compactRaw.reasoningEffort === 'string' && compactRaw.reasoningEffort.trim()
          ? compactRaw.reasoningEffort.trim()
          : DEFAULT_CONTEXT_SETTINGS.compact.reasoningEffort,
      preserveUiHistory:
        typeof compactRaw.preserveUiHistory === 'boolean'
          ? compactRaw.preserveUiHistory
          : DEFAULT_CONTEXT_SETTINGS.compact.preserveUiHistory,
    },
  };
}

export function getContextSettings(): ContextManagementSettings {
  const savedStr = db.getSetting(SETTINGS_KEY, '');
  if (!savedStr) {
    return structuredClone(DEFAULT_CONTEXT_SETTINGS);
  }
  try {
    const parsed = JSON.parse(savedStr);
    return normalizeContextSettings(parsed);
  } catch {
    return structuredClone(DEFAULT_CONTEXT_SETTINGS);
  }
}

export function updateContextSettings(
  patch: Partial<ContextManagementSettings> | Record<string, any>
): ContextManagementSettings {
  const current = getContextSettings();
  const merged = {
    ...current,
    ...patch,
    sliding: {
      ...current.sliding,
      ...(patch.sliding || {}),
    },
    compact: {
      ...current.compact,
      ...(patch.compact || {}),
    },
  };
  const normalized = normalizeContextSettings(merged);
  db.setSetting(SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

export function getActiveContextState(targetId: string, sessionId?: string): ActiveContextState {
  const raw = db.getSetting(`${SESSION_CONTEXT_STATE_PREFIX}${targetId}`, '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return {
          targetId,
          sessionId: parsed.sessionId || sessionId || targetId,
          mode: parsed.mode || 'compact',
          excludedMessageIds: Array.isArray(parsed.excludedMessageIds)
            ? parsed.excludedMessageIds
            : [],
          compactedSummary: parsed.compactedSummary || null,
          updatedAt: parsed.updatedAt || Date.now(),
        };
      }
    } catch {
      // ignore malformed
    }
  }
  return {
    targetId,
    sessionId: sessionId || targetId,
    mode: getContextSettings().mode,
    excludedMessageIds: [],
    compactedSummary: null,
    updatedAt: Date.now(),
  };
}

export function saveActiveContextState(state: ActiveContextState): ActiveContextState {
  const updated: ActiveContextState = {
    ...state,
    updatedAt: Date.now(),
  };
  db.setSetting(`${SESSION_CONTEXT_STATE_PREFIX}${state.targetId}`, JSON.stringify(updated));
  return updated;
}

export function clearActiveContextState(targetId: string): void {
  const empty: ActiveContextState = {
    targetId,
    sessionId: targetId,
    mode: getContextSettings().mode,
    excludedMessageIds: [],
    compactedSummary: null,
    updatedAt: Date.now(),
  };
  db.setSetting(`${SESSION_CONTEXT_STATE_PREFIX}${targetId}`, JSON.stringify(empty));
}

export function saveContextRunRecord(run: ContextRunRecord): ContextRunRecord {
  liveRunsById.set(run.id, run);
  const list = sessionRunIds.get(run.sessionId) || [];
  if (!list.includes(run.id)) {
    list.push(run.id);
    sessionRunIds.set(run.sessionId, list);
  }

  // Persist up to 50 recent runs per session in settings store
  const persisted = getPersistedSessionRuns(run.sessionId);
  const idx = persisted.findIndex((r) => r.id === run.id);
  if (idx >= 0) {
    persisted[idx] = run;
  } else {
    persisted.push(run);
  }
  const trimmed = persisted
    .sort((a, b) => a.startedAt - b.startedAt)
    .slice(-50);
  db.setSetting(`${CONTEXT_RUNS_KEY_PREFIX}${run.sessionId}`, JSON.stringify(trimmed));
  return run;
}

function getPersistedSessionRuns(sessionId: string): ContextRunRecord[] {
  const raw = db.getSetting(`${CONTEXT_RUNS_KEY_PREFIX}${sessionId}`, '');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function listContextRunsForSession(
  sessionId: string,
  targetId?: string
): ContextRunRecord[] {
  const persisted = getPersistedSessionRuns(sessionId);
  const merged = new Map<string, ContextRunRecord>();
  for (const r of persisted) {
    merged.set(r.id, r);
  }
  const ids = sessionRunIds.get(sessionId) || [];
  for (const id of ids) {
    const live = liveRunsById.get(id);
    if (live) {
      merged.set(id, live);
    }
  }
  for (const live of liveRunsById.values()) {
    if (live.sessionId === sessionId || live.targetId === sessionId) {
      merged.set(live.id, live);
    }
  }
  let runs = Array.from(merged.values());
  if (targetId) {
    runs = runs.filter((r) => r.targetId === targetId);
  }
  return runs.sort((a, b) => b.startedAt - a.startedAt);
}

export function listAllRecentContextRuns(limit = 50): ContextRunRecord[] {
  const allSettings = db.getAllSettings();
  const merged = new Map<string, ContextRunRecord>();

  for (const [k, v] of Object.entries(allSettings)) {
    if (k.startsWith(CONTEXT_RUNS_KEY_PREFIX)) {
      try {
        const arr = JSON.parse(v);
        if (Array.isArray(arr)) {
          for (const item of arr) {
            if (item && item.id) merged.set(item.id, item);
          }
        }
      } catch {
        // ignore
      }
    }
  }
  for (const live of liveRunsById.values()) {
    merged.set(live.id, live);
  }
  return Array.from(merged.values())
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, limit);
}

export function getContextRunById(runId: string): ContextRunRecord | null {
  const live = liveRunsById.get(runId);
  if (live) return live;
  const all = listAllRecentContextRuns(200);
  return all.find((r) => r.id === runId) || null;
}

export function markTargetPausedForContext(info: {
  targetId: string;
  sessionId: string;
  scope: ContextAgentScope;
  agentName: string;
  method: 'compact' | 'sliding';
  runId: string;
}) {
  const entry = { ...info, pausedAt: Date.now() };
  pausedTargets.set(info.targetId, entry);
  contextEvents.emit({
    type: 'context_agent_paused',
    sessionId: info.sessionId,
    targetId: info.targetId,
    runId: info.runId,
    payload: entry,
    timestamp: entry.pausedAt,
  });
}

export function markTargetResumedFromContext(targetId: string) {
  const existing = pausedTargets.get(targetId);
  pausedTargets.delete(targetId);
  if (existing) {
    contextEvents.emit({
      type: 'context_agent_resumed',
      sessionId: existing.sessionId,
      targetId: existing.targetId,
      runId: existing.runId,
      payload: {
        ...existing,
        resumedAt: Date.now(),
        pausedDurationMs: Date.now() - existing.pausedAt,
      },
      timestamp: Date.now(),
    });
  }
}

export function getPausedTargetsForSession(sessionId: string, targetId?: string) {
  const list: Array<{
    targetId: string;
    sessionId: string;
    scope: ContextAgentScope;
    agentName: string;
    method: 'compact' | 'sliding';
    runId: string;
    pausedAt: number;
  }> = [];
  for (const item of pausedTargets.values()) {
    if (item.sessionId === sessionId || item.targetId === sessionId) {
      if (!targetId || item.targetId === targetId) {
        list.push(item);
      }
    }
  }
  return list;
}

export function estimateTextTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function estimateOpenAIMessageTokens(msg: OpenAIChatMessage): number {
  let total = 4; // per-message framing overhead
  if (typeof msg.content === 'string') {
    total += estimateTextTokens(msg.content);
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        total += estimateTextTokens(part.text);
      } else if (part?.type === 'image_url') {
        total += 765; // approximate vision tile token cost
      }
    }
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      total += estimateTextTokens(tc.function?.name);
      total += estimateTextTokens(tc.function?.arguments);
      total += 8;
    }
  }
  if (msg.name) total += estimateTextTokens(msg.name);
  return total;
}

export function estimateMessagesArrayTokens(messages: OpenAIChatMessage[]): number {
  let sum = 0;
  for (const m of messages) {
    sum += estimateOpenAIMessageTokens(m);
  }
  return sum;
}
