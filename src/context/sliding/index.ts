import {
  ContextAgentScope,
  ContextManagementSettings,
  ContextMessageItem,
  ContextRunRecord,
} from '../types.js';
import {
  ActiveContextState,
  contextEvents,
  estimateTextTokens,
  markTargetPausedForContext,
  markTargetResumedFromContext,
  saveActiveContextState,
  saveContextRunRecord,
} from '../store.js';
import { groupMessagesIntoAtomicUnits } from './classifier.js';

export interface SlidingWindowInput {
  sessionId: string;
  targetId: string;
  scope: ContextAgentScope;
  agentName: string;
  providerId: string;
  modelId: string;
  contextWindow: number;
  systemPrompt: string;
  activeHistory: ContextMessageItem[];
  currentState: ActiveContextState;
  settings: ContextManagementSettings;
  forceRun?: boolean;
}

export interface SlidingWindowOutput {
  triggered: boolean;
  runRecord?: ContextRunRecord;
  updatedState: ActiveContextState;
  remainingMessages: ContextMessageItem[];
  tokensBefore: number;
  tokensAfter: number;
}

function generateRunId(): string {
  return `ctx_slide_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Sliding Window Context Engine (`src/context/sliding`):
 * - Triggers when total LLM context reaches `triggerPercent` (default 99%) of `contextWindow` (or when `forceRun=true`).
 * - Pauses the running main agent / sub-agent execution, removes `removePercent` (default 30%) of oldest eligible context,
 *   updates persistent session context state, and resumes the paused agent.
 * - NEVER removes or touches:
 *   1. System prompt
 *   2. Memory (inlined in system prompt AND any `memory_search` / `.mythgram/memory` file interactions)
 *   3. Knowledge (`knowledge_search` / `.mythgram/knowledge` file interactions)
 *   4. Latest user input (old user inputs are allowed to be pruned, ONLY the latest user input is untouched)
 *   5. Any active ReAct tool calls/results belonging to the current turn after the latest user input if needed to keep the active tool chain coherent, OR keeps atomic assistant+tool pairs intact.
 */
export async function executeSlidingWindowEngine(
  input: SlidingWindowInput
): Promise<SlidingWindowOutput> {
  const {
    sessionId,
    targetId,
    scope,
    agentName,
    providerId,
    modelId,
    contextWindow,
    systemPrompt,
    activeHistory,
    currentState,
    settings,
    forceRun = false,
  } = input;

  const systemTokens = estimateTextTokens(systemPrompt) + 4;
  const compactedSummaryTokens = currentState.compactedSummary
    ? currentState.compactedSummary.tokens + 8
    : 0;
  const historyTokens = activeHistory.reduce(
    (sum, m) => sum + Math.max(1, m.tokens || estimateTextTokens(m.content)),
    0
  );
  const tokensBefore = systemTokens + compactedSummaryTokens + historyTokens;

  const triggerRatio = (settings.sliding.triggerPercent || 99) / 100;
  const thresholdTokens = Math.floor(contextWindow * triggerRatio);

  if (!forceRun && tokensBefore < thresholdTokens) {
    return {
      triggered: false,
      updatedState: currentState,
      remainingMessages: activeHistory,
      tokensBefore,
      tokensAfter: tokensBefore,
    };
  }

  const runId = generateRunId();
  const startedAt = Date.now();

  // Pause main/sub-agent execution while processing sliding window removal
  markTargetPausedForContext({
    targetId,
    sessionId,
    scope,
    agentName,
    method: 'sliding',
    runId,
  });

  const { units } = groupMessagesIntoAtomicUnits(activeHistory, {
    preserveMemory: settings.sliding.preserveMemory,
    preserveKnowledge: settings.sliding.preserveKnowledge,
  });

  const protectedMessageCount = units
    .filter((u) => u.isProtected)
    .reduce((acc, u) => acc + u.messages.length, 0);

  const initialRecord: ContextRunRecord = {
    id: runId,
    sessionId,
    targetId,
    scope,
    agentName,
    method: 'sliding',
    status: 'running',
    providerId,
    modelId,
    contextWindow,
    triggerPercent: settings.sliding.triggerPercent,
    tokensBefore,
    tokensAfter: tokensBefore,
    removedTokens: 0,
    messagesBefore: activeHistory.length,
    messagesAfter: activeHistory.length,
    removedMessagesCount: 0,
    preservedInfo: {
      systemPromptProtected: true,
      latestUserInputProtected: true,
      memoryProtected: settings.sliding.preserveMemory,
      knowledgeProtected: settings.sliding.preserveKnowledge,
      protectedMessageCount,
    },
    reasoning: '',
    summary: '',
    startedAt,
  };

  saveContextRunRecord(initialRecord);
  contextEvents.emit({
    type: 'context_run_start',
    sessionId,
    targetId,
    runId,
    payload: initialRecord,
    timestamp: startedAt,
  });

  try {
    // Identify removable (oldest first) vs protected units
    // Note: Also protect the final trailing incomplete ReAct step right at the end if the very last unit is an active tool response to the latest user turn, UNLESS there are plenty of older units.
    // Specifically, `u.isProtected` already protects `latestUserInput`, `memory`, and `knowledge`.
    const removableUnits = units.filter((u) => !u.isProtected);
    const removableTotalTokens = removableUnits.reduce((acc, u) => acc + u.tokens, 0);

    // Target 30% removal: remove 30% of the active LLM context (capped by removable tokens)
    const removeRatio = (settings.sliding.removePercent || 30) / 100;
    const desiredRemoveTokens = Math.max(
      1,
      Math.ceil(Math.max(removableTotalTokens * removeRatio, tokensBefore * removeRatio))
    );

    const removedIds = new Set<string>();
    let removedTokensCount = 0;
    let removedUnitsCount = 0;

    for (const unit of removableUnits) {
      if (removedTokensCount >= desiredRemoveTokens && removedUnitsCount > 0) {
        break;
      }
      for (const m of unit.messages) {
        removedIds.add(m.id);
      }
      removedTokensCount += unit.tokens;
      removedUnitsCount++;
    }

    const remainingMessages = activeHistory.filter((m) => !removedIds.has(m.id));
    const afterHistoryTokens = remainingMessages.reduce(
      (sum, m) => sum + Math.max(1, m.tokens || estimateTextTokens(m.content)),
      0
    );
    const tokensAfter = systemTokens + compactedSummaryTokens + afterHistoryTokens;

    const mergedExcluded = Array.from(
      new Set([...(currentState.excludedMessageIds || []), ...Array.from(removedIds)])
    );

    const updatedState = saveActiveContextState({
      ...currentState,
      mode: 'sliding',
      excludedMessageIds: mergedExcluded,
    });

    const reportLines = [
      `Sliding Window pruned ${removedIds.size} old message(s) (~${removedTokensCount.toLocaleString()} tokens, target ${settings.sliding.removePercent}%).`,
      `Protected & Untouched: System Prompt (${systemTokens.toLocaleString()} tokens), Memory (${
        settings.sliding.preserveMemory ? 'Yes' : 'Off'
      }), Knowledge (${
        settings.sliding.preserveKnowledge ? 'Yes' : 'Off'
      }), Latest User Input (Yes).`,
      `Context Reduced: ${tokensBefore.toLocaleString()} → ${tokensAfter.toLocaleString()} tokens (${Math.round(
        (tokensAfter / Math.max(1, contextWindow)) * 1000
      ) / 10}% of ${contextWindow.toLocaleString()}).`,
    ].join('\n');

    const completedRecord: ContextRunRecord = {
      ...initialRecord,
      status: 'completed',
      tokensAfter,
      removedTokens: Math.max(0, tokensBefore - tokensAfter),
      messagesAfter: remainingMessages.length,
      removedMessagesCount: removedIds.size,
      reasoning: `Analyzed ${units.length} atomic conversation unit(s): ${removableUnits.length} removable, ${
        units.length - removableUnits.length
      } protected (system prompt, memory, knowledge, latest user input). Pruned ${removedUnitsCount} oldest unit(s).`,
      summary: reportLines,
      completedAt: Date.now(),
    };

    saveContextRunRecord(completedRecord);
    contextEvents.emit({
      type: 'context_run_done',
      sessionId,
      targetId,
      runId,
      payload: completedRecord,
      timestamp: completedRecord.completedAt!,
    });

    return {
      triggered: true,
      runRecord: completedRecord,
      updatedState,
      remainingMessages,
      tokensBefore,
      tokensAfter,
    };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    const failedRecord: ContextRunRecord = {
      ...initialRecord,
      status: 'error',
      error: errMsg,
      completedAt: Date.now(),
    };
    saveContextRunRecord(failedRecord);
    contextEvents.emit({
      type: 'context_run_error',
      sessionId,
      targetId,
      runId,
      payload: failedRecord,
      timestamp: Date.now(),
    });
    return {
      triggered: false,
      runRecord: failedRecord,
      updatedState: currentState,
      remainingMessages: activeHistory,
      tokensBefore,
      tokensAfter: tokensBefore,
    };
  } finally {
    markTargetResumedFromContext(targetId);
  }
}

export { groupMessagesIntoAtomicUnits } from './classifier.js';
