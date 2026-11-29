export type ContextManagementMode = 'compact' | 'sliding' | 'off';

export interface ContextManagementSettings {
  /** Active context management mode. Default: 'compact' */
  mode: ContextManagementMode;
  /** Whether context management is also shared with sub-agents. Default: true */
  enableSubAgents: boolean;

  /** Sliding window settings */
  sliding: {
    /** Trigger percentage of context window (1-100). Default: 99 */
    triggerPercent: number;
    /** Percentage of old removable context tokens to remove (1-90). Default: 30 */
    removePercent: number;
    /** Always preserve memory search / memory file reads in sliding window. Default: true */
    preserveMemory: boolean;
    /** Always preserve knowledge search / knowledge file reads in sliding window. Default: true */
    preserveKnowledge: boolean;
  };

  /** Context compaction settings (No token budget limit — summary agent outputs as much as needed) */
  compact: {
    /** Trigger percentage of context window (1-100). Default: 90 */
    triggerPercent: number;
    /** Optional custom instructions appended to the compaction summary agent prompt */
    customInstructions: string;
    /** Reasoning effort override for summary agent ('inherit' uses main agent reasoning_effort) */
    reasoningEffort: string;
    /** Permanently replace compacted messages in active LLM context while keeping UI chat history intact, or replace session context records */
    preserveUiHistory: boolean;
  };
}

export const DEFAULT_CONTEXT_SETTINGS: ContextManagementSettings = {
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

export interface OpenAIChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: any;
  name?: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

export interface ContextMessageItem {
  id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  tool_calls?: string;
  tool_call_id?: string;
  name?: string;
  tokens: number;
  created_at: number;
}

export type ContextOperationMethod = 'compact' | 'sliding';
export type ContextAgentScope = 'main' | 'sub_agent' | 'multi_agent';
export type ContextRunStatus = 'running' | 'completed' | 'error' | 'aborted';

export interface PausedTargetInfo {
  targetId: string;
  sessionId: string;
  scope: ContextAgentScope;
  agentName: string;
  method: 'compact' | 'sliding';
  runId: string;
  pausedAt: number;
}

export interface ContextRunRecord {
  id: string;
  /** Session ID of the main chat session (for sub-agent runs, this is parentSessionId) */
  sessionId: string;
  /** Target execution stream ID (equals sessionId for main agent, or subAgent runId for sub-agent) */
  targetId: string;
  scope: ContextAgentScope;
  agentName: string;
  method: ContextOperationMethod;
  status: ContextRunStatus;
  providerId: string;
  modelId: string;
  contextWindow: number;
  triggerPercent: number;
  tokensBefore: number;
  tokensAfter: number;
  removedTokens: number;
  messagesBefore: number;
  messagesAfter: number;
  removedMessagesCount: number;
  preservedInfo: {
    systemPromptProtected: boolean;
    latestUserInputProtected: boolean;
    memoryProtected: boolean;
    knowledgeProtected: boolean;
    protectedMessageCount: number;
  };
  /** Live / final reasoning & thinking stream block (separate from final summary output) */
  reasoning: string;
  /** Pure final summary output (ONLY the summary, zero thinking/preamble) or sliding report */
  summary: string;
  error?: string;
  startedAt: number;
  completedAt?: number;
}

export interface ContextStreamEvent {
  type:
    | 'context_run_start'
    | 'context_run_PauseAgent'
    | 'context_run_reasoning_delta'
    | 'context_run_summary_delta'
    | 'context_run_done'
    | 'context_run_error'
    | 'context_agent_paused'
    | 'context_agent_resumed';
  sessionId: string;
  targetId: string;
  runId: string;
  payload: any;
  timestamp: number;
}
