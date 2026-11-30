import { db, MessageRow } from '../db/index.js';
import {
  ContextAgentScope,
  ContextManagementMode,
  ContextMessageItem,
  ContextRunRecord,
  OpenAIChatMessage,
} from './types.js';
import {
  ActiveContextState,
  clearActiveContextState,
  contextEvents,
  estimateMessagesArrayTokens,
  estimateTextTokens,
  getActiveContextState,
  getContextRunById,
  getContextSettings,
  getPausedTargetsForSession,
  listAllRecentContextRuns,
  listContextRunsForSession,
  updateContextSettings,
} from './store.js';
import { executeSlidingWindowEngine } from './sliding/index.js';
import { executeContextCompactionEngine } from './compact/index.js';

export * from './types.js';
export {
  contextEvents,
  getContextSettings,
  updateContextSettings,
  getActiveContextState,
  clearActiveContextState,
  listContextRunsForSession,
  listAllRecentContextRuns,
  getContextRunById,
  getPausedTargetsForSession,
  estimateTextTokens,
  estimateMessagesArrayTokens,
};
export { executeSlidingWindowEngine } from './sliding/index.js';
export {
  executeContextCompactionEngine,
  runCompactionSummaryAgent,
} from './compact/index.js';

export interface PrepareManagedContextParams {
  /** Main chat session ID (for sub-agents, pass `parentSessionId`) */
  sessionId: string;
  /** Target stream ID (`sessionId` for main agent, `runId` for sub-agent) */
  targetId: string;
  scope: ContextAgentScope;
  agentName: string;
  providerId: string;
  modelId: string;
  contextWindow: number;
  /** Untouched system prompt (includes memory when present) */
  systemPrompt: string;
  /** Raw messages from `db.getSessionMessages(targetId)` */
  historyRows: MessageRow[];
  signal?: AbortSignal;
  /** Force immediate compaction or sliding execution (e.g. manual trigger from UI) */
  forceMethod?: 'compact' | 'sliding';
  /**
   * Per-run context method override (used by multi-agent teams that pin their own
   * method). When omitted the user's globally selected method is used.
   */
  modeOverride?: ContextManagementMode;
}

export interface PreparedManagedContext {
  apiMessages: OpenAIChatMessage[];
  totalContextTokens: number;
  triggered: boolean;
  methodUsed?: 'compact' | 'sliding';
  runRecord?: ContextRunRecord;
  state: ActiveContextState;
}

function mapRowsToContextItems(rows: MessageRow[]): ContextMessageItem[] {
  return rows
    .filter((r) => r.role !== 'system')
    .map((r) => ({
      id: r.id,
      role: r.role,
      content: r.content || '',
      reasoning: r.reasoning || '',
      tool_calls: r.tool_calls,
      tool_call_id: r.tool_call_id,
      name: r.name,
      tokens: r.tokens && r.tokens > 0 ? r.tokens : estimateTextTokens(r.content || ''),
      created_at: r.created_at,
    }));
}

function buildOpenAIMessagesFromManagedState(
  systemPrompt: string,
  compactedSummary: string | null | undefined,
  remainingMessages: ContextMessageItem[]
): OpenAIChatMessage[] {
  const apiMessages: OpenAIChatMessage[] = [
    {
      role: 'system',
      content: systemPrompt,
    },
  ];

  // If Context Compaction has produced a summary, inject it as the compacted context block
  // right after the untouched system prompt and before the untouched latest user input (and any subsequent turns).
  if (compactedSummary && compactedSummary.trim()) {
    apiMessages.push({
      role: 'user',
      content: `[Compacted Session Context Summary]\nThe earlier conversation and tool execution history was compacted into the authoritative summary below. Treat all facts, file paths, decisions, and state below as completed context, then continue seamlessly with the latest user input.\n\n${compactedSummary.trim()}`,
    });
    apiMessages.push({
      role: 'assistant',
      content:
        'Understood. I have loaded the compacted session context summary and will continue directly from this state.',
    });
  }

  for (const row of remainingMessages) {
    if (row.role === 'system') continue;
    if (row.role === 'assistant') {
      const msg: OpenAIChatMessage = {
        role: 'assistant',
        content: row.content || null,
      };
      if (row.tool_calls) {
        try {
          const parsedCalls = JSON.parse(row.tool_calls);
          if (Array.isArray(parsedCalls) && parsedCalls.length > 0) {
            msg.tool_calls = parsedCalls;
          }
        } catch {
          // ignore
        }
      }
      apiMessages.push(msg);
    } else if (row.role === 'tool') {
      apiMessages.push({
        role: 'tool',
        tool_call_id: row.tool_call_id || 'call_unknown',
        name: row.name,
        content: row.content,
      });
    } else if (row.role === 'user') {
      apiMessages.push({
        role: 'user',
        content: row.content,
      });
    }
  }

  return apiMessages;
}

/**
 * Shared Context Management Coordinator (`src/context/index.ts`)
 * Used by BOTH the Main Agent (`src/agents/agent.ts`) AND Sub-Agents (`src/agents/sub-agent.ts`).
 *
 * Execution Flow when threshold is reached:
 * 1. Main agent / sub-agent loop pauses before sending the LLM request.
 * 2. Executes the configured context management method:
 *    - `compact` (default, 90% trigger): Runs `src/context/compact/agent.ts` using the user's active LLM settings,
 *      with NO token budget cap, streaming reasoning and pure final summary separately, leaving System Prompt
 *      and Latest User Input untouched, and replacing the agent's context with `[System Prompt, Summary, Latest User Input]`.
 *    - `sliding` (99% trigger, removes 30%): Runs `src/context/sliding/index.ts`, removing 30% oldest eligible context
 *      while leaving System Prompt, Memory, Knowledge, and Latest User Input untouched.
 * 3. If `preserveUiHistory` is false in compact settings, also prunes excluded messages from SQLite; otherwise
 *    preserves full chat scrollback in WebUI while keeping the LLM context clean and compacted.
 * 4. Resumes the paused main agent / sub-agent with the newly managed `apiMessages`.
 */
export async function prepareManagedAgentContext(
  params: PrepareManagedContextParams
): Promise<PreparedManagedContext> {
  const settings = getContextSettings();
  let state = getActiveContextState(params.targetId, params.sessionId);

  const allItems = mapRowsToContextItems(params.historyRows);
  const excludedSet = new Set(state.excludedMessageIds || []);

  // Filter out messages already excluded by an earlier sliding window or compaction pass
  let activeHistory = allItems.filter((item) => !excludedSet.has(item.id));

  // Determine effective mode for this scope
  let effectiveMode: ContextManagementMode =
    params.forceMethod || params.modeOverride || settings.mode;
  if (!params.forceMethod && params.scope === 'sub_agent' && !settings.enableSubAgents) {
    effectiveMode = 'off';
  }

  let triggered = false;
  let methodUsed: 'compact' | 'sliding' | undefined;
  let runRecord: ContextRunRecord | undefined;

  if (effectiveMode === 'compact') {
    const res = await executeContextCompactionEngine({
      sessionId: params.sessionId,
      targetId: params.targetId,
      scope: params.scope,
      agentName: params.agentName,
      providerId: params.providerId,
      modelId: params.modelId,
      contextWindow: params.contextWindow,
      systemPrompt: params.systemPrompt,
      activeHistory,
      currentState: state,
      settings,
      signal: params.signal,
      forceRun: Boolean(params.forceMethod === 'compact'),
    });

    state = res.updatedState;
    activeHistory = res.remainingMessages;
    triggered = res.triggered;
    runRecord = res.runRecord;
    if (triggered) {
      methodUsed = 'compact';
      if (!settings.compact.preserveUiHistory && state.excludedMessageIds.length > 0) {
        db.deleteMessagesByIds(params.targetId, state.excludedMessageIds);
      }
    }
  } else if (effectiveMode === 'sliding') {
    const res = await executeSlidingWindowEngine({
      sessionId: params.sessionId,
      targetId: params.targetId,
      scope: params.scope,
      agentName: params.agentName,
      providerId: params.providerId,
      modelId: params.modelId,
      contextWindow: params.contextWindow,
      systemPrompt: params.systemPrompt,
      activeHistory,
      currentState: state,
      settings,
      forceRun: Boolean(params.forceMethod === 'sliding'),
    });

    state = res.updatedState;
    activeHistory = res.remainingMessages;
    triggered = res.triggered;
    runRecord = res.runRecord;
    if (triggered) {
      methodUsed = 'sliding';
    }
  }

  const apiMessages = buildOpenAIMessagesFromManagedState(
    params.systemPrompt,
    state.compactedSummary?.summary,
    activeHistory
  );

  const totalContextTokens = estimateMessagesArrayTokens(apiMessages);

  return {
    apiMessages,
    totalContextTokens,
    triggered,
    methodUsed,
    runRecord,
    state,
  };
}
