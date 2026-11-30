import { db } from '../db/index.js';
import { getProviderRuntimeCredentials } from '../providers/index.js';
import { getOpenAIToolsList, executeNativeTool } from '../tools/index.js';
import { isMcpToolName } from '../mcp/index.js';
import { prepareManagedAgentContext } from '../context/index.js';
import type { ContextManagementMode } from '../context/index.js';
import { agentEvents, streamChatCompletionWithRetry } from '../agents/agent.js';

/**
 * Shared multi-agent execution engine (`src/multi-agent/engine.ts`).
 *
 * The leader and every member use the exact same LLM provider, model, API key,
 * headers and reasoning effort as the user's main agent. Memory is never injected;
 * only the context agent (compaction / sliding window, following the user's selected
 * method) is used so each participant's context can be compacted independently.
 *
 * All messages go through the same 2-second RAM buffer → SQLite flush loop as
 * sub-agents, so a browser refresh never loses a token.
 */

const activeControllers = new Map<string, AbortController>();

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function generateMultiAgentId(prefix: string = 'mamsg'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isMultiAgentStreamRunning(streamId: string): boolean {
  return activeControllers.has(streamId);
}

export function abortMultiAgentStream(streamId: string): boolean {
  const controller = activeControllers.get(streamId);
  if (!controller) return false;
  try {
    controller.abort();
  } catch {
    // ignore
  }
  return true;
}

export function sanitizeToolResultForTransport(result: any): any {
  if (!result || Array.isArray(result) || typeof result !== 'object') return result;
  const copy: any = { ...result };
  if (typeof copy.data_url === 'string' && copy.data_url.length > 500) {
    copy.data_url = '[image_data_attached_as_vision_input]';
  }
  return copy;
}

export interface MultiAgentRunOptions {
  /** Stream id the messages are persisted under (`sessionId` or `${sessionId}::${personaId}`). */
  streamId: string;
  /** Team chat session id (used for context-run bookkeeping + UI). */
  sessionId: string;
  teamId: string;
  teamName: string;
  personaName: string;
  agentLabel: string;
  workspace: string;
  providerId: string;
  modelId: string;
  systemPrompt: string;
  /** Restricts the exposed tools; empty = all tools. */
  allowedTools?: string[];
  /** Projected context mode from the team (empty = user's global selection). */
  contextMode?: ContextManagementMode;
  signal?: AbortSignal;
  /** Parent abort controller registry key (set by the orchestrator). */
  controllerKey?: string;
  executeTool: (
    toolName: string,
    args: any,
    ctx: {
      streamId: string;
      workspace: string;
      visionSupport: boolean;
      signal: AbortSignal;
      onVisionAttachment: (att: any) => void;
    }
  ) => Promise<any>;
}

export interface MultiAgentRunResult {
  finalText: string;
  aborted: boolean;
  error?: string;
}

/**
 * Runs one full ReAct loop for a leader or a team member until it stops calling tools.
 */
export async function runMultiAgentTurn(
  options: MultiAgentRunOptions
): Promise<MultiAgentRunResult> {
  const {
    streamId,
    sessionId,
    teamId,
    teamName,
    personaName,
    agentLabel,
    workspace,
    providerId,
    modelId,
    systemPrompt,
    allowedTools,
    contextMode,
    executeTool,
  } = options;

  const abortController = new AbortController();
  activeControllers.set(streamId, abortController);
  if (options.controllerKey) activeControllers.set(options.controllerKey, abortController);
  db.setStreamActive(streamId, true);
  db.setStreamActive(sessionId, true);

  if (options.signal) {
    if (options.signal.aborted) abortController.abort();
    else
      options.signal.addEventListener('abort', () => abortController.abort(), {
        once: true,
      });
  }

  const reasoningEffort = db.getSetting('reasoning_effort', 'default');
  const pendingVisionQueue: {
    type: 'image';
    mimeType: string;
    dataUrl: string;
    filePath: string;
  }[] = [];
  let visionSupported: boolean | null = null;
  let finalText = '';

  agentEvents.emit({
    type: 'multi_agent_status',
    sessionId,
    payload: {
      status: 'running',
      streamId,
      teamId,
      teamName,
      personaName,
      agentLabel,
    },
    timestamp: Date.now(),
  } as any);

  try {
    while (!abortController.signal.aborted) {
      const providerCreds = getProviderRuntimeCredentials(providerId, modelId);
      if (visionSupported === null) visionSupported = providerCreds.visionSupport;

      const historyRows = db.getSessionMessages(streamId);
      const managed = await prepareManagedAgentContext({
        sessionId,
        targetId: streamId,
        scope: 'multi_agent',
        agentName: `${teamName} — ${agentLabel}`,
        providerId,
        modelId,
        contextWindow: providerCreds.contextWindow,
        systemPrompt,
        historyRows,
        signal: abortController.signal,
        modeOverride: contextMode || undefined,
      });

      if (abortController.signal.aborted) break;

      const apiMessages: any[] = managed.apiMessages;
      agentEvents.emit({
        type: 'context_usage',
        sessionId,
        payload: {
          streamId,
          personaName,
          contextTokens: managed.totalContextTokens,
          contextWindow: providerCreds.contextWindow,
        },
        timestamp: Date.now(),
      });

      if (pendingVisionQueue.length > 0 && visionSupported) {
        const visionParts: any[] = [
          { type: 'text', text: 'Attached image(s) from read_image tool for visual inspection:' },
        ];
        while (pendingVisionQueue.length > 0) {
          const item = pendingVisionQueue.shift()!;
          visionParts.push({ type: 'image_url', image_url: { url: item.dataUrl } });
        }
        apiMessages.push({ role: 'user', content: visionParts });
      } else {
        pendingVisionQueue.length = 0;
      }

      const toolsList = getOpenAIToolsList(visionSupported ?? true, allowedTools, {
        teamTools: true,
      });
      const assistantMsgId = generateMultiAgentId('maast');

      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: streamId,
        role: 'assistant',
        content: '',
        reasoning: '',
        tokens: 0,
        createdAt: Date.now(),
      });

      agentEvents.emit({
        type: 'assistant_start',
        sessionId: streamId,
        payload: { messageId: assistantMsgId, personaName, teamSessionId: sessionId },
        timestamp: Date.now(),
      });

      const streamResult = await streamChatCompletionWithRetry({
        sessionId: streamId,
        assistantMsgId,
        baseUrl: providerCreds.baseUrl,
        apiKey: providerCreds.apiKey,
        headers: providerCreds.headers,
        model: modelId,
        messages: apiMessages,
        tools: toolsList,
        reasoningEffort,
        signal: abortController.signal,
      });

      if (abortController.signal.aborted) break;

      if (streamResult.visionRejected) {
        visionSupported = false;
        continue;
      }

      const toolCalls = streamResult.toolCalls;
      const toolCallsJson = toolCalls.length > 0 ? JSON.stringify(toolCalls) : undefined;

      if (streamResult.content && streamResult.content.trim()) {
        finalText = streamResult.content;
      }

      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: streamId,
        role: 'assistant',
        content: streamResult.content,
        reasoning: streamResult.reasoning,
        toolCallsJson,
        tokens: estimateTokens(streamResult.content + streamResult.reasoning),
      });

      agentEvents.emit({
        type: 'assistant_done',
        sessionId: streamId,
        payload: {
          messageId: assistantMsgId,
          content: streamResult.content,
          reasoning: streamResult.reasoning,
          toolCalls,
          personaName,
          teamSessionId: sessionId,
        },
        timestamp: Date.now(),
      });

      if (toolCalls.length === 0) break;

      for (const tc of toolCalls) {
        if (abortController.signal.aborted) break;

        const callId = tc.id || generateMultiAgentId('macall');
        const toolName = tc.function?.name || '';
        let parsedArgs: any = {};
        try {
          parsedArgs = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          parsedArgs = {};
        }

        const activityId = generateMultiAgentId('maact');
        const startedAt = Date.now();

        db.upsertToolActivity({
          id: activityId,
          session_id: streamId,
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
          sessionId: streamId,
          payload: {
            activityId,
            toolCallId: callId,
            toolName,
            args: parsedArgs,
            personaName,
            teamSessionId: sessionId,
          },
          timestamp: startedAt,
        });

        let toolOutputObj: any;
        let status: 'completed' | 'error' = 'completed';

        try {
          if (
            allowedTools &&
            allowedTools.length > 0 &&
            !allowedTools.includes(toolName) &&
            !isMcpToolName(toolName)
          ) {
            throw new Error(`Tool "${toolName}" is not enabled for ${agentLabel}.`);
          }
          toolOutputObj = await executeTool(toolName, parsedArgs, {
            streamId,
            workspace,
            visionSupport: Boolean(visionSupported),
            signal: abortController.signal,
            onVisionAttachment: (att) => pendingVisionQueue.push(att),
          });
        } catch (toolErr: any) {
          status = 'error';
          toolOutputObj = { error: true, message: toolErr?.message || String(toolErr) };
        }

        const transportSafeOutput = sanitizeToolResultForTransport(toolOutputObj);
        const llmResultStr = JSON.stringify(transportSafeOutput);

        db.upsertToolActivity({
          id: activityId,
          session_id: streamId,
          tool_call_id: callId,
          tool_name: toolName,
          args_json: JSON.stringify(parsedArgs),
          result_json: llmResultStr,
          status,
          created_at: startedAt,
          updated_at: Date.now(),
        });

        const toolMsgId = generateMultiAgentId('matool');
        db.createOrUpdateRamMessage({
          id: toolMsgId,
          sessionId: streamId,
          role: 'tool',
          name: toolName,
          toolCallId: callId,
          content: llmResultStr,
          tokens: estimateTokens(llmResultStr),
          createdAt: Date.now(),
        });

        agentEvents.emit({
          type: 'tool_call_done',
          sessionId: streamId,
          payload: {
            activityId,
            toolCallId: callId,
            toolName,
            args: parsedArgs,
            result: transportSafeOutput,
            status,
            personaName,
            teamSessionId: sessionId,
          },
          timestamp: Date.now(),
        });
      }
    }

    const aborted = abortController.signal.aborted;
    agentEvents.emit({
      type: 'multi_agent_status',
      sessionId,
      payload: {
        status: aborted ? 'aborted' : 'completed',
        streamId,
        teamId,
        personaName,
        agentLabel,
        finalOutput: finalText,
      },
      timestamp: Date.now(),
    } as any);

    return { finalText, aborted };
  } catch (err: any) {
    const message = err?.message || String(err);
    agentEvents.emit({
      type: 'error',
      sessionId: streamId,
      payload: { message, personaName, teamSessionId: sessionId },
      timestamp: Date.now(),
    });
    agentEvents.emit({
      type: 'multi_agent_status',
      sessionId,
      payload: { status: 'error', streamId, personaName, agentLabel, error: message },
      timestamp: Date.now(),
    } as any);
    return { finalText, aborted: false, error: message };
  } finally {
    activeControllers.delete(streamId);
    if (options.controllerKey) activeControllers.delete(options.controllerKey);
    db.setStreamActive(streamId, false);
    if (!isMultiAgentStreamRunning(sessionId)) db.setStreamActive(sessionId, false);
    db.flushRamToSqlite();
  }
}

/** Appends a plain user message into a participant's SQLite-backed stream. */
export function appendMultiAgentUserMessage(streamId: string, content: string): string {
  const id = generateMultiAgentId('mausr');
  db.createOrUpdateRamMessage({
    id,
    sessionId: streamId,
    role: 'user',
    content,
    tokens: estimateTokens(content),
    createdAt: Date.now(),
  });
  db.flushRamToSqlite();
  return id;
}