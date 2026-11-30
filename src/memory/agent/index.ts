import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, MemoryAgentRunRow, MessageRow } from '../../db/index.js';
import { getDataDir } from '../../datadir/index.js';
import { getProviderRuntimeCredentials } from '../../providers/index.js';
import { getOpenAIToolsList, executeNativeTool } from '../../tools/index.js';
import { agentEvents, streamChatCompletionWithRetry } from '../../agents/agent.js';
import { ensureMemoryStore, listMemoryEntries } from '../index.js';
import { isMultiAgentSession } from '../../multi-agent/store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Default wake-up delay: 15 minutes without a new user message. */
export const MEMORY_AGENT_DEFAULT_INTERVAL_MINUTES = 15;
export const MEMORY_AGENT_MIN_INTERVAL_MINUTES = 1;
export const MEMORY_AGENT_MAX_INTERVAL_MINUTES = 24 * 60;
export const MEMORY_AGENT_INTERVAL_MS = MEMORY_AGENT_DEFAULT_INTERVAL_MINUTES * 60 * 1000;

const SETTINGS_KEY = 'memory_agent_settings';
const PENDING_PREFIX = 'memory_agent_pending_';
const LAST_INPUT_PREFIX = 'memory_agent_last_input_';

/** File tools are enough for the memory agent to inspect and curate its own files. */
export const MEMORY_AGENT_ALLOWED_TOOLS = [
  'file_read',
  'file_write',
  'str_replace',
  'file_list',
  'read_directory',
  'grep',
  'glob',
  'memory_search',
];

const MAX_MEMORY_AGENT_ITERATIONS = 25;
const MAX_TRANSCRIPT_CHARS = 180_000;
const MAX_ASSISTANT_CHARS = 12_000;
const MAX_TOOL_CHARS = 4_000;

export interface MemoryAgentSettings {
  enabled: boolean;
  intervalMinutes: number;
}

export const DEFAULT_MEMORY_AGENT_SETTINGS: MemoryAgentSettings = {
  enabled: true,
  intervalMinutes: MEMORY_AGENT_DEFAULT_INTERVAL_MINUTES,
};

export interface MemoryAgentTiming {
  enabled: boolean;
  intervalMs: number;
  lastInputAt: number | null;
  nextRunAt: number | null;
  pending: boolean;
  running: boolean;
}

export interface MemoryAgentEvent {
  type: string;
  sessionId: string;
  payload: any;
  timestamp: number;
}

type MemoryAgentEventSubscriber = (event: MemoryAgentEvent) => void;

class MemoryAgentEventBus {
  private subscribers: Map<string, Set<MemoryAgentEventSubscriber>> = new Map();

  public subscribe(sessionId: string, cb: MemoryAgentEventSubscriber): () => void {
    let set = this.subscribers.get(sessionId);
    if (!set) {
      set = new Set();
      this.subscribers.set(sessionId, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) {
        this.subscribers.delete(sessionId);
      }
    };
  }

  public emit(event: MemoryAgentEvent) {
    const set = this.subscribers.get(event.sessionId);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(event);
      } catch {
        // ignore subscriber errors
      }
    }
  }
}

/** Live event bus for the memory-agent dashboard (main session id as the channel). */
export const memoryAgentEvents = new MemoryAgentEventBus();

// Per-session wake-up timers and in-flight runs.
const timers = new Map<string, NodeJS.Timeout>();
const runningSessions = new Set<string>();
const activeControllers = new Map<string, { sessionId: string; controller: AbortController }>();

function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function pendingKey(sessionId: string): string {
  return `${PENDING_PREFIX}${sessionId}`;
}

function lastInputKey(sessionId: string): string {
  return `${LAST_INPUT_PREFIX}${sessionId}`;
}

function truncate(text: string, max: number): string {
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max)}\n…[truncated]` : text;
}

// ==================== SETTINGS ====================

function normalizeIntervalMinutes(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return null;
  if (parsed < MEMORY_AGENT_MIN_INTERVAL_MINUTES || parsed > MEMORY_AGENT_MAX_INTERVAL_MINUTES) {
    return null;
  }
  return parsed;
}

export function getMemoryAgentSettingsLimits() {
  return {
    minMinutes: MEMORY_AGENT_MIN_INTERVAL_MINUTES,
    maxMinutes: MEMORY_AGENT_MAX_INTERVAL_MINUTES,
    defaultMinutes: MEMORY_AGENT_DEFAULT_INTERVAL_MINUTES,
  };
}

export function getMemoryAgentSettings(): MemoryAgentSettings {
  const raw = db.getSetting(SETTINGS_KEY, '');
  if (!raw) return { ...DEFAULT_MEMORY_AGENT_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    return {
      enabled:
        typeof parsed?.enabled === 'boolean'
          ? parsed.enabled
          : DEFAULT_MEMORY_AGENT_SETTINGS.enabled,
      intervalMinutes:
        normalizeIntervalMinutes(parsed?.intervalMinutes) ??
        MEMORY_AGENT_DEFAULT_INTERVAL_MINUTES,
    };
  } catch {
    return { ...DEFAULT_MEMORY_AGENT_SETTINGS };
  }
}

export function updateMemoryAgentSettings(
  patch: Partial<MemoryAgentSettings> | Record<string, any>
): MemoryAgentSettings {
  const current = getMemoryAgentSettings();
  let intervalMinutes = current.intervalMinutes;
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'intervalMinutes')) {
    const parsed = normalizeIntervalMinutes(patch.intervalMinutes);
    if (parsed === null) {
      throw new Error(
        `Memory agent interval must be a whole number between ${MEMORY_AGENT_MIN_INTERVAL_MINUTES} and ${MEMORY_AGENT_MAX_INTERVAL_MINUTES} minutes.`
      );
    }
    intervalMinutes = parsed;
  }

  const next: MemoryAgentSettings = {
    enabled:
      typeof patch?.enabled === 'boolean' ? patch.enabled : current.enabled,
    intervalMinutes,
  };
  db.setSetting(SETTINGS_KEY, JSON.stringify(next));

  if (!next.enabled) {
    clearAllTimers();
    abortAllMemoryAgentRuns();
    // Drop pending countdowns so re-enabling does not trigger a burst of catch-up builds.
    for (const session of db.listSessions()) {
      db.setSetting(pendingKey(session.id), '0');
      emitTiming(session.id);
    }
  } else {
    // Re-arms every pending countdown with the new interval.
    startMemoryAgentScheduler();
  }
  return next;
}

// ==================== TIMING & SCHEDULER ====================

export function computeMemoryAgentRemainingMs(
  lastInputAt: number | null,
  now: number = Date.now(),
  intervalMs: number = MEMORY_AGENT_INTERVAL_MS
): number | null {
  if (!lastInputAt || !Number.isFinite(lastInputAt)) return null;
  return Math.max(0, lastInputAt + intervalMs - now);
}

export function getMemoryAgentTiming(sessionId: string): MemoryAgentTiming {
  const lastInputRaw = Number(db.getSetting(lastInputKey(sessionId), '0'));
  const lastInputAt = Number.isFinite(lastInputRaw) && lastInputRaw > 0 ? lastInputRaw : null;
  const pending = db.getSetting(pendingKey(sessionId), '0') === '1';
  const settings = getMemoryAgentSettings();
  const intervalMs = settings.intervalMinutes * 60 * 1000;
  return {
    enabled: settings.enabled,
    intervalMs,
    lastInputAt,
    nextRunAt: pending && lastInputAt ? lastInputAt + intervalMs : null,
    pending,
    running: runningSessions.has(sessionId),
  };
}

function emitTiming(sessionId: string) {
  memoryAgentEvents.emit({
    type: 'memory_timer',
    sessionId,
    payload: {
      timing: getMemoryAgentTiming(sessionId),
      settings: getMemoryAgentSettings(),
    },
    timestamp: Date.now(),
  });
}

function clearTimer(sessionId: string) {
  const existing = timers.get(sessionId);
  if (existing) {
    clearTimeout(existing);
    timers.delete(sessionId);
  }
}

function clearAllTimers() {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}

function armTimer(sessionId: string, delayMs: number) {
  clearTimer(sessionId);
  const timer = setTimeout(() => {
    timers.delete(sessionId);
    void handleTimer(sessionId);
  }, Math.max(0, delayMs));
  if (typeof timer.unref === 'function') timer.unref();
  timers.set(sessionId, timer);
}

/**
 * Records a new user message in the session. Every user input resets the configured
 * countdown. When the countdown is already running this replaces the pending timer.
 */
export function noteUserInput(sessionId: string): void {
  if (!sessionId) return;
  // Multi-agent team chats only use the context agent — never the Memory Agent.
  if (isMultiAgentSession(sessionId)) return;
  db.setSetting(lastInputKey(sessionId), String(Date.now()));
  db.setSetting(pendingKey(sessionId), '1');
  const settings = getMemoryAgentSettings();
  if (settings.enabled) {
    armTimer(sessionId, settings.intervalMinutes * 60 * 1000);
  }
  emitTiming(sessionId);
}

/**
 * Cancels the pending countdown without touching an in-flight build. The countdown
 * stays stopped until the user sends another message in the session.
 */
export function stopMemoryAgentTiming(sessionId: string): MemoryAgentTiming {
  clearTimer(sessionId);
  db.setSetting(pendingKey(sessionId), '0');
  db.setSetting(lastInputKey(sessionId), '0');
  emitTiming(sessionId);
  return getMemoryAgentTiming(sessionId);
}

async function handleTimer(sessionId: string) {
  if (isMultiAgentSession(sessionId)) return;
  // A queued timer must never wake a chat that has already been deleted.
  if (!db.getSession(sessionId)) {
    clearTimer(sessionId);
    db.setSetting(pendingKey(sessionId), '0');
    db.setSetting(lastInputKey(sessionId), '0');
    return;
  }

  const settings = getMemoryAgentSettings();
  if (!settings.enabled) {
    db.setSetting(pendingKey(sessionId), '0');
    emitTiming(sessionId);
    return;
  }

  // A previous build is still streaming. Try again shortly without losing the request.
  if (runningSessions.has(sessionId)) {
    armTimer(sessionId, 60_000);
    return;
  }

  const contextRows = db.getSessionMessages(sessionId).filter((m) => m.role !== 'system');
  if (contextRows.length === 0) {
    db.setSetting(pendingKey(sessionId), '0');
    emitTiming(sessionId);
    return;
  }

  // The build starts now; the countdown must not restart until the user writes again.
  db.setSetting(pendingKey(sessionId), '0');
  emitTiming(sessionId);

  try {
    await runMemoryAgentForSession(sessionId, 'timer');
  } catch (err) {
    console.error(`[MemoryAgent] Background build failed for session ${sessionId}:`, err);
  }
}

/** Re-arms persisted countdowns on startup so a build survives an app restart. */
export function startMemoryAgentScheduler(): void {
  clearAllTimers();
  const settings = getMemoryAgentSettings();
  if (!settings.enabled) return;

  const intervalMs = settings.intervalMinutes * 60 * 1000;
  const now = Date.now();
  for (const session of db.listSessions()) {
    if (db.getSetting(pendingKey(session.id), '0') !== '1') continue;
    const lastInputAt = Number(db.getSetting(lastInputKey(session.id), '0'));
    if (!Number.isFinite(lastInputAt) || lastInputAt <= 0) continue;

    const remaining = lastInputAt + intervalMs - now;
    if (remaining <= 0) {
      emitTiming(session.id);
      setImmediate(() => {
        void handleTimer(session.id);
      });
    } else {
      armTimer(session.id, remaining);
      emitTiming(session.id);
    }
  }
}

/** Cancels every countdown and aborts in-flight builds (used on profile switch). */
export function resetMemoryAgentScheduler(): void {
  clearAllTimers();
  abortAllMemoryAgentRuns();
}

/**
 * A process restart cannot resume an in-flight LLM stream, so mark every run that was
 * still `running` in SQLite as aborted before the scheduler re-arms countdowns.
 */
export function recoverInterruptedMemoryAgentRuns(): number {
  const now = Date.now();
  let recovered = 0;
  for (const run of db.listMemoryAgentRuns(undefined, 1000)) {
    if (run.status !== 'running') continue;
    db.upsertMemoryAgentRun({
      ...run,
      status: 'aborted',
      error: 'Interrupted by application restart.',
      final_output:
        run.final_output || 'Memory Agent run was interrupted by an application restart.',
      completed_at: now,
      updated_at: now,
    });
    recovered++;
  }
  return recovered;
}

export function abortAllMemoryAgentRuns(): void {
  for (const { controller } of activeControllers.values()) {
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }
}

export function abortMemoryAgentRun(runId: string): boolean {
  const entry = activeControllers.get(runId);
  if (!entry) return false;
  entry.controller.abort();
  return true;
}

/** Stops all memory-agent work for a session that is being deleted or reset. */
export function stopMemoryAgentForSession(sessionId: string): void {
  clearTimer(sessionId);
  for (const entry of activeControllers.values()) {
    if (entry.sessionId === sessionId) {
      try {
        entry.controller.abort();
      } catch {
        // ignore
      }
    }
  }
  db.setSetting(pendingKey(sessionId), '0');
  db.setSetting(lastInputKey(sessionId), '0');
}

// ==================== VIEWS ====================

function viewRun(run: MemoryAgentRunRow) {
  return {
    ...run,
    isRunning: run.status === 'running' && activeControllers.has(run.id),
  };
}

export function getMemoryAgentSessionView(sessionId: string) {
  if (isMultiAgentSession(sessionId)) {
    // Team chats never run the Memory Agent; report it as absent instead of a countdown.
    return {
      settings: getMemoryAgentSettings(),
      timing: null,
      running: false,
      runs: [],
      disabledReason: 'multi_agent',
    };
  }
  return {
    settings: getMemoryAgentSettings(),
    timing: getMemoryAgentTiming(sessionId),
    running: runningSessions.has(sessionId),
    runs: db.listMemoryAgentRuns(sessionId, 30).map(viewRun),
  };
}

export function getMemoryAgentRunDetail(runId: string) {
  const run = db.getMemoryAgentRun(runId);
  if (!run) return null;
  return {
    run: viewRun(run),
    messages: db.getSessionMessages(runId),
    activities: db.getSessionToolActivities(runId),
  };
}

// ==================== PROMPT & CONTEXT ====================

export function buildMemoryTranscript(rows: MessageRow[]): string {
  const parts: string[] = [
    '### Main Agent Conversation Context (system prompt excluded)',
    `Messages: ${rows.length}`,
  ];

  for (const row of rows) {
    if (row.role === 'user') {
      parts.push(`[USER]\n${truncate(row.content || '', MAX_ASSISTANT_CHARS)}`);
      continue;
    }
    if (row.role === 'assistant') {
      let block = `[ASSISTANT]\n${truncate(row.content || '', MAX_ASSISTANT_CHARS)}`;
      if (row.tool_calls) {
        try {
          const calls = JSON.parse(row.tool_calls);
          if (Array.isArray(calls) && calls.length > 0) {
            const lines = calls.map(
              (call: any) =>
                `- ${call?.function?.name || 'tool'}(${truncate(
                  call?.function?.arguments || '',
                  400
                )})`
            );
            block += `\nTool calls:\n${lines.join('\n')}`;
          }
        } catch {
          // ignore malformed tool_calls JSON
        }
      }
      parts.push(block);
      continue;
    }
    if (row.role === 'tool') {
      parts.push(
        `[TOOL RESULT${row.name ? `:${row.name}` : ''}]\n${truncate(
          row.content || '',
          MAX_TOOL_CHARS
        )}`
      );
    }
  }

  let transcript = parts.join('\n\n');
  if (transcript.length > MAX_TRANSCRIPT_CHARS) {
    transcript =
      '[... earlier context truncated ...]\n\n' +
      transcript.slice(-MAX_TRANSCRIPT_CHARS);
  }
  return transcript;
}

async function loadMemoryAgentSystemPrompt(
  memoryDir: string,
  memoryFiles: string
): Promise<string> {
  const promptPath = path.join(__dirname, 'system-prompt.md');
  let raw: string;
  try {
    raw = await fs.readFile(promptPath, 'utf-8');
  } catch {
    raw = `# Mythgram Memory Agent\n\nCurate the memory files in ${memoryDir}.\n\n${memoryFiles}\n`;
  }
  return raw
    .replace(/\$\{memoryDir\}/g, memoryDir)
    .replace(/\$\{memoryFiles\}/g, memoryFiles);
}

async function describeMemoryFiles(): Promise<string> {
  const entries = await listMemoryEntries();
  if (entries.length === 0) return '- (no memory files found)';
  return entries
    .map(
      (entry) =>
        `- \`${entry.file}\` — ${entry.name}${
          entry.description ? `: ${entry.description}` : ''
        } (path: ${entry.file_path})`
    )
    .join('\n');
}

function rowsToApiMessages(rows: MessageRow[]): any[] {
  const out: any[] = [];
  for (const row of rows) {
    if (row.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: row.tool_call_id || '',
        content: row.content || '',
      });
      continue;
    }
    if (row.role === 'assistant') {
      const msg: any = { role: 'assistant', content: row.content || '' };
      if (row.tool_calls) {
        try {
          const parsed = JSON.parse(row.tool_calls);
          if (Array.isArray(parsed) && parsed.length > 0) msg.tool_calls = parsed;
        } catch {
          // ignore malformed tool_calls JSON
        }
      }
      if (!msg.content && !msg.tool_calls) continue;
      out.push(msg);
      continue;
    }
    out.push({ role: row.role, content: row.content || '' });
  }
  return out;
}

/** Rejects any file tool call that points outside the memory directory. */
function assertMemoryToolPaths(args: any, memoryDir: string) {
  const candidates = [args?.file_path, args?.path, args?.directory_path].filter(
    (value) => typeof value === 'string' && value.trim().length > 0
  );
  for (const candidate of candidates) {
    // "." is resolved by the file tools against `context.workspace` (the memory dir).
    if (candidate === '.' || candidate === './') continue;
    const resolved = path.resolve(candidate);
    const relative = path.relative(memoryDir, resolved);
    if (relative === '') continue;
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(
        `The Memory Agent may only access files inside its memory directory (${memoryDir}).`
      );
    }
  }
}

// ==================== RUNNER ====================

/**
 * Runs one memory build for a session. It reads the main agent's context (system prompt
 * excluded), lets the LLM curate the memory files with file tools, and streams every token
 * and tool activity through `memoryAgentEvents` and the regular `agentEvents` run bus.
 */
export async function runMemoryAgentForSession(
  sessionId: string,
  trigger: 'timer' | 'manual' = 'timer',
  options?: { signal?: AbortSignal }
): Promise<MemoryAgentRunRow | null> {
  if (!sessionId) return null;
  if (runningSessions.has(sessionId)) return null;

  const settings = getMemoryAgentSettings();
  if (trigger === 'timer' && !settings.enabled) return null;

  if (isMultiAgentSession(sessionId)) {
    throw new Error('The Memory Agent is not available for multi-agent team chats.');
  }
  const session = db.getSession(sessionId);
  if (!session) return null;

  const contextRows = db.getSessionMessages(sessionId).filter((m) => m.role !== 'system');
  if (contextRows.length === 0) return null;

  await ensureMemoryStore();
  const memoryDir = getDataDir().memoryDir;

  const runId = generateId('memrun');
  const now = Date.now();
  const controller = new AbortController();
  runningSessions.add(sessionId);
  activeControllers.set(runId, { sessionId, controller });
  if (options?.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }

  const run: MemoryAgentRunRow = {
    id: runId,
    session_id: sessionId,
    status: 'running',
    trigger,
    context_message_count: contextRows.length,
    files_updated: '[]',
    reasoning: '',
    final_output: '',
    error: null,
    started_at: now,
    completed_at: null,
    created_at: now,
    updated_at: now,
  };

  let forwardUnsub: (() => void) | null = null;
  try {
    // The chat may have been deleted after the initial lookup but before the run row exists.
    if (!db.getSession(sessionId)) return null;
    db.upsertMemoryAgentRun(run);
    db.setStreamActive(runId, true);

    const transcript = buildMemoryTranscript(contextRows);
    db.createOrUpdateRamMessage({
      id: generateId('memusr'),
      sessionId: runId,
      role: 'user',
      content: transcript,
      tokens: estimateTokens(transcript),
      createdAt: now,
    });

    // Mirror every token/tool event from the dedicated run stream onto the parent
    // session channel so the memory dashboard can subscribe by chat session id.
    forwardUnsub = agentEvents.subscribe(runId, (evt) => {
      memoryAgentEvents.emit({
        type: evt.type,
        sessionId,
        payload: { ...evt.payload, runId },
        timestamp: evt.timestamp,
      });
    });

    memoryAgentEvents.emit({
      type: 'memory_run_start',
      sessionId,
      payload: { run: viewRun(run), timing: getMemoryAgentTiming(sessionId) },
      timestamp: now,
    });
    agentEvents.emit({
      type: 'memory_agent_status' as any,
      sessionId,
      payload: { status: 'running', runId, timing: getMemoryAgentTiming(sessionId) },
      timestamp: now,
    });

    const filesUpdated = new Set<string>();
    const reasoningParts: string[] = [];
    let finalOutput = '';
    let iterations = 0;
    let finalStatus: 'completed' | 'aborted' | 'error' = 'completed';
    let errorMessage: string | null = null;

    try {
      while (!controller.signal.aborted && iterations < MAX_MEMORY_AGENT_ITERATIONS) {
        // The chat may have been deleted while this background build was streaming.
        if (!db.getSession(sessionId)) {
          finalStatus = 'aborted';
          errorMessage = 'Session was deleted while the memory build was running.';
          break;
        }
        iterations++;
        const creds = getProviderRuntimeCredentials(session.provider_id, session.model_id);
        const reasoningEffort = db.getSetting('reasoning_effort', 'default');
        // Re-read the file list each turn so files written earlier in this run are visible.
        const memoryFiles = await describeMemoryFiles();
        const systemPrompt = await loadMemoryAgentSystemPrompt(memoryDir, memoryFiles);
        const historyRows = db.getSessionMessages(runId);
        const apiMessages = [
          { role: 'system', content: systemPrompt },
          ...rowsToApiMessages(historyRows),
        ];
        const toolsList = getOpenAIToolsList(false, MEMORY_AGENT_ALLOWED_TOOLS);

        const assistantMsgId = generateId('memmsg');
        db.createOrUpdateRamMessage({
          id: assistantMsgId,
          sessionId: runId,
          role: 'assistant',
          content: '',
          reasoning: '',
          tokens: 0,
          createdAt: Date.now(),
        });
        agentEvents.emit({
          type: 'assistant_start',
          sessionId: runId,
          payload: { messageId: assistantMsgId },
          timestamp: Date.now(),
        });

        const streamResult = await streamChatCompletionWithRetry({
          sessionId: runId,
          assistantMsgId,
          baseUrl: creds.baseUrl,
          apiKey: creds.apiKey,
          headers: creds.headers,
          model: session.model_id,
          messages: apiMessages,
          tools: toolsList,
          reasoningEffort,
          signal: controller.signal,
        });

        if (controller.signal.aborted) break;

        const toolCalls = streamResult.toolCalls || [];
        db.createOrUpdateRamMessage({
          id: assistantMsgId,
          sessionId: runId,
          role: 'assistant',
          content: streamResult.content,
          reasoning: streamResult.reasoning,
          toolCallsJson: toolCalls.length > 0 ? JSON.stringify(toolCalls) : undefined,
          tokens: estimateTokens(streamResult.content + streamResult.reasoning),
        });
        agentEvents.emit({
          type: 'assistant_done',
          sessionId: runId,
          payload: {
            messageId: assistantMsgId,
            content: streamResult.content,
            reasoning: streamResult.reasoning,
            toolCalls,
          },
          timestamp: Date.now(),
        });

        if (streamResult.reasoning?.trim()) reasoningParts.push(streamResult.reasoning.trim());
        if (streamResult.content?.trim()) finalOutput = streamResult.content.trim();

        if (toolCalls.length === 0) break;

        for (const tc of toolCalls) {
          if (controller.signal.aborted) break;

          const callId = tc.id || generateId('memcall');
          const toolName = tc.function?.name || '';
          const rawArgs = tc.function?.arguments || '{}';
          let parsedArgs: any = {};
          try {
            parsedArgs = JSON.parse(rawArgs);
          } catch {
            parsedArgs = {};
          }

          const activityId = generateId('memact');
          const startedAt = Date.now();
          db.upsertToolActivity({
            id: activityId,
            session_id: runId,
            tool_call_id: callId,
            tool_name: toolName,
            args_json: JSON.stringify(parsedArgs),
            result_json: '',
            status: 'running',
            created_at: startedAt,
            updated_at: startedAt,
          });
          agentEvents.emit({
            type: 'tool_call_start',
            sessionId: runId,
            payload: { activityId, toolCallId: callId, toolName, args: parsedArgs },
            timestamp: startedAt,
          });

          let toolOutput: any;
          let status: 'completed' | 'error' = 'completed';
          try {
            if (!MEMORY_AGENT_ALLOWED_TOOLS.includes(toolName)) {
              throw new Error(
                `Tool "${toolName}" is not available to the Memory Agent.`
              );
            }
            assertMemoryToolPaths(parsedArgs, memoryDir);
            toolOutput = await executeNativeTool(toolName, parsedArgs, {
              sessionId: runId,
              toolCallId: callId,
              activityId,
              workspace: memoryDir,
              visionSupport: false,
              signal: controller.signal,
            });
            if (
              (toolName === 'file_write' || toolName === 'str_replace') &&
              typeof parsedArgs.file_path === 'string'
            ) {
              const relative = path.relative(
                memoryDir,
                path.resolve(parsedArgs.file_path)
              );
              if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
                filesUpdated.add(relative.split(path.sep).join('/'));
              }
            }
          } catch (toolErr: any) {
            status = 'error';
            toolOutput = {
              error: true,
              message: toolErr?.message || String(toolErr),
            };
          }

          const resultJson = JSON.stringify(toolOutput ?? { success: true });
          db.upsertToolActivity({
            id: activityId,
            session_id: runId,
            tool_call_id: callId,
            tool_name: toolName,
            args_json: JSON.stringify(parsedArgs),
            result_json: resultJson,
            status,
            created_at: startedAt,
            updated_at: Date.now(),
          });
          db.createOrUpdateRamMessage({
            id: generateId('memtool'),
            sessionId: runId,
            role: 'tool',
            name: toolName,
            toolCallId: callId,
            content: resultJson,
            tokens: estimateTokens(resultJson),
            createdAt: Date.now(),
          });
          agentEvents.emit({
            type: 'tool_call_done',
            sessionId: runId,
            payload: {
              activityId,
              toolCallId: callId,
              toolName,
              args: parsedArgs,
              result: toolOutput,
              status,
            },
            timestamp: Date.now(),
          });
        }
      }

      if (controller.signal.aborted) {
        finalStatus = 'aborted';
      } else if (iterations >= MAX_MEMORY_AGENT_ITERATIONS && !finalOutput) {
        finalOutput =
          'Memory Agent reached its iteration limit before producing a final report.';
      }
    } catch (err: any) {
      finalStatus = controller.signal.aborted ? 'aborted' : 'error';
      errorMessage = err?.message || String(err);
    }

    const completedAt = Date.now();
    const cleanOutput =
      finalOutput.trim() ||
      (finalStatus === 'completed'
        ? 'Memory Agent finished without a textual report.'
        : finalStatus === 'aborted'
        ? 'Memory Agent run was aborted.'
        : `Memory Agent failed: ${errorMessage || 'unknown error'}`);

    const finished: MemoryAgentRunRow = {
      ...run,
      status: finalStatus,
      files_updated: JSON.stringify([...filesUpdated].sort()),
      reasoning: reasoningParts.join('\n\n'),
      final_output: cleanOutput,
      error: errorMessage,
      completed_at: completedAt,
      updated_at: completedAt,
    };
    // Do not resurrect a run whose chat was deleted while the build was streaming.
    if (!db.getSession(sessionId)) {
      return null;
    }

    db.upsertMemoryAgentRun(finished);
    db.flushRamToSqlite();

    memoryAgentEvents.emit({
      type: finalStatus === 'error' ? 'memory_run_error' : 'memory_run_done',
      sessionId,
      payload: { run: viewRun(finished), timing: getMemoryAgentTiming(sessionId) },
      timestamp: completedAt,
    });
    agentEvents.emit({
      type: 'memory_agent_status' as any,
      sessionId,
      payload: {
        status: finalStatus,
        runId,
        timing: getMemoryAgentTiming(sessionId),
      },
      timestamp: completedAt,
    });

    return finished;
  } finally {
    forwardUnsub?.();
    activeControllers.delete(runId);
    runningSessions.delete(sessionId);
    db.setStreamActive(runId, false);
    db.flushRamToSqlite();
  }
}
