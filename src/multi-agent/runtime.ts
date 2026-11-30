import { db } from '../db/index.js';
import { getProviderRuntimeCredentials } from '../providers/index.js';
import { getOpenAIToolsList, executeNativeTool } from '../tools/index.js';
import { agentEvents, streamChatCompletionWithRetry } from '../agents/agent.js';
import { prepareManagedAgentContext } from '../context/index.js';

export interface MultiAgentTurnContext {
  chatId: string;
  teamId: string;
  teamName: string;
  streamId: string;
  agentId: string;
  agentName: string;
  systemPrompt: string;
  isLeader: boolean;
}

const activeControllers = new Map<string, AbortController>();

export function isMultiAgentAgentRunning(streamId: string): boolean {
  return activeControllers.has(streamId);
}

export function abortMultiAgentAgent(streamId: string): boolean {
  const controller = activeControllers.get(streamId);
  if (!controller) return false;
  controller.abort();
  activeControllers.delete(streamId);
  db.setStreamActive(streamId, false);
  db.flushRamToSqlite();
  agentEvents.emit({
    type: 'session_status',
    sessionId: streamId,
    payload: { status: 'aborted' },
    timestamp: Date.now(),
  });
  return true;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeToolResultForTransport(result: any): any {
  if (!result || Array.isArray(result) || typeof result !== 'object') return result;
  const copy: any = { ...result };
  if (typeof copy.data_url === 'string' && copy.data_url.length > 500) {
    copy.data_url = '[image_data_attached_as_vision_input]';
  }
  return copy;
}

export function buildMultiAgentSystemPrompt(
  systemPrompt: string,
  teamName: string,
  isLeader: boolean,
  workspace: string
): string {
  return `${systemPrompt}

## Multi-Agent Operating Environment
- Team: ${teamName}
- Your Role: ${isLeader ? 'Team Leader' : 'Team Member'}
- Active Workspace Root: ${workspace}
- You are a persistent team agent, not a temporary sub-agent. The same full Mythgram runtime and every native tool are available to you.
- Always use ABSOLUTE file paths starting with "/".
- Execute all required steps with your native tools until the user's request is fully complete, then reply with a clear final answer.`;
}

function buildSystemPrompt(ctx: MultiAgentTurnContext, workspace: string): string {
  return buildMultiAgentSystemPrompt(
    ctx.systemPrompt,
    ctx.teamName,
    ctx.isLeader,
    workspace
  );
}

/**
 * Runs one multi-agent turn (leader or member) with the exact main-agent runtime,
 * full tool access, no memory agent, and the user-selected context management method.
 */
export async function runMultiAgentAgentTurn(ctx: MultiAgentTurnContext): Promise<void> {
  if (activeControllers.has(ctx.streamId)) return;

  const session = db.getSession(ctx.chatId);
  if (!session) throw new Error(`Multi-agent chat ${ctx.chatId} not found.`);

  const controller = new AbortController();
  activeControllers.set(ctx.streamId, controller);
  db.setStreamActive(ctx.streamId, true);

  if (ctx.isLeader) {
    db.updateSession(ctx.chatId, { status: 'running' });
  }
  agentEvents.emit({
    type: 'session_status',
    sessionId: ctx.streamId,
    payload: { status: 'running', agentId: ctx.agentId },
    timestamp: Date.now(),
  });

  const pendingVisionQueue: {
    type: 'image';
    mimeType: string;
    dataUrl: string;
    filePath: string;
  }[] = [];
  let visionSupported: boolean | null = null;
  let visionFailureNotice = false;

  try {
    while (!controller.signal.aborted) {
      const providerCreds = getProviderRuntimeCredentials(
        session.provider_id,
        session.model_id
      );
      if (visionSupported === null) visionSupported = providerCreds.visionSupport;
      const reasoningEffort = db.getSetting('reasoning_effort', 'default');
      const systemPrompt = buildSystemPrompt(ctx, session.workspace);
      const historyRows = db.getSessionMessages(ctx.streamId);

      // Context management uses the method selected by the user (compact / sliding / off).
      const managedContext = await prepareManagedAgentContext({
        sessionId: ctx.chatId,
        targetId: ctx.streamId,
        scope: 'multi_agent',
        agentName: ctx.isLeader ? `Team Leader: ${ctx.agentName}` : `Team Member: ${ctx.agentName}`,
        providerId: session.provider_id,
        modelId: session.model_id,
        contextWindow: providerCreds.contextWindow,
        systemPrompt,
        historyRows,
        signal: controller.signal,
      });

      if (controller.signal.aborted) break;

      const apiMessages: any[] = managedContext.apiMessages;
      const totalContextTokens = managedContext.totalContextTokens;

      if (pendingVisionQueue.length > 0 && visionSupported) {
        const visionParts: any[] = [
          {
            type: 'text',
            text: 'Attached image(s) from read_image tool for visual inspection:',
          },
        ];
        while (pendingVisionQueue.length > 0) {
          const item = pendingVisionQueue.shift()!;
          visionParts.push({ type: 'image_url', image_url: { url: item.dataUrl } });
        }
        apiMessages.push({ role: 'user', content: visionParts });
      } else {
        pendingVisionQueue.length = 0;
      }

      if (visionFailureNotice) {
        apiMessages.push({
          role: 'user',
          content:
            'System notice: the image returned by read_image could not be analyzed because the current model does not accept image/vision inputs. Continue with OCR/text tools.',
        });
        visionFailureNotice = false;
      }

      if (ctx.isLeader) {
        db.updateSession(ctx.chatId, { context_tokens: totalContextTokens });
      }
      db.upsertMultiAgentAgentContext({
        chat_id: ctx.chatId,
        agent_id: ctx.agentId,
        context_tokens: totalContextTokens,
        context_window: providerCreds.contextWindow,
        updated_at: Date.now(),
      });
      agentEvents.emit({
        type: 'context_usage',
        sessionId: ctx.streamId,
        payload: {
          contextTokens: totalContextTokens,
          contextWindow: providerCreds.contextWindow,
        },
        timestamp: Date.now(),
      });

      const toolsList = getOpenAIToolsList(visionSupported ?? true);
      const assistantMsgId = generateId('msg');

      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: ctx.streamId,
        role: 'assistant',
        content: '',
        reasoning: '',
        tokens: 0,
        createdAt: Date.now(),
      });

      agentEvents.emit({
        type: 'assistant_start',
        sessionId: ctx.streamId,
        payload: { messageId: assistantMsgId, agentId: ctx.agentId },
        timestamp: Date.now(),
      });

      const streamResult = await streamChatCompletionWithRetry({
        sessionId: ctx.streamId,
        assistantMsgId,
        baseUrl: providerCreds.baseUrl,
        apiKey: providerCreds.apiKey,
        headers: providerCreds.headers,
        model: session.model_id,
        messages: apiMessages,
        tools: toolsList,
        reasoningEffort,
        signal: controller.signal,
      });

      if (controller.signal.aborted) break;

      if (streamResult.visionRejected) {
        const notice =
          'The attached image could not be analyzed because this model does not support image inputs. Continuing with text/OCR tools instead.';
        db.createOrUpdateRamMessage({
          id: assistantMsgId,
          sessionId: ctx.streamId,
          role: 'assistant',
          content: notice,
          reasoning: '',
          tokens: estimateTokens(notice),
        });
        agentEvents.emit({
          type: 'assistant_done',
          sessionId: ctx.streamId,
          payload: { messageId: assistantMsgId, content: notice, reasoning: '', toolCalls: [] },
          timestamp: Date.now(),
        });
        visionSupported = false;
        visionFailureNotice = true;
        db.flushRamToSqlite();
        continue;
      }

      const toolCalls = streamResult.toolCalls;
      const toolCallsJson = toolCalls.length > 0 ? JSON.stringify(toolCalls) : undefined;

      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: ctx.streamId,
        role: 'assistant',
        content: streamResult.content,
        reasoning: streamResult.reasoning,
        toolCallsJson,
        tokens: estimateTokens(streamResult.content + streamResult.reasoning),
      });

      agentEvents.emit({
        type: 'assistant_done',
        sessionId: ctx.streamId,
        payload: {
          messageId: assistantMsgId,
          content: streamResult.content,
          reasoning: streamResult.reasoning,
          toolCalls,
        },
        timestamp: Date.now(),
      });

      if (toolCalls.length === 0) break;

      for (const tc of toolCalls) {
        if (controller.signal.aborted) break;

        const callId = tc.id || generateId('call');
        const toolName = tc.function?.name || '';
        let parsedArgs: any = {};
        try {
          parsedArgs = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          parsedArgs = {};
        }

        const activityId = generateId('act');
        const startedAt = Date.now();

        db.upsertToolActivity({
          id: activityId,
          session_id: ctx.streamId,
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
          sessionId: ctx.streamId,
          payload: { activityId, toolCallId: callId, toolName, args: parsedArgs },
          timestamp: startedAt,
        });

        let toolOutputObj: any;
        let status: 'completed' | 'error' = 'completed';

        try {
          toolOutputObj = await executeNativeTool(toolName, parsedArgs, {
            sessionId: ctx.streamId,
            toolCallId: callId,
            activityId,
            workspace: session.workspace,
            visionSupport: Boolean(visionSupported),
            signal: controller.signal,
            onVisionAttachment: (att) => pendingVisionQueue.push(att),
            onUiAction: (action) => {
              agentEvents.emit({
                type: 'ui_action',
                sessionId: ctx.streamId,
                payload: action,
                timestamp: Date.now(),
              });
            },
          });
        } catch (toolErr: any) {
          status = 'error';
          toolOutputObj = {
            error: true,
            message: toolErr?.message || String(toolErr),
          };
        }

        const transportSafeOutput = sanitizeToolResultForTransport(toolOutputObj);
        const resultStr = JSON.stringify(transportSafeOutput);

        db.upsertToolActivity({
          id: activityId,
          session_id: ctx.streamId,
          tool_call_id: callId,
          tool_name: toolName,
          args_json: JSON.stringify(parsedArgs),
          result_json: resultStr,
          status,
          created_at: startedAt,
          updated_at: Date.now(),
        });

        const toolMsgId = generateId('msg');
        db.createOrUpdateRamMessage({
          id: toolMsgId,
          sessionId: ctx.streamId,
          role: 'tool',
          name: toolName,
          toolCallId: callId,
          content: resultStr,
          tokens: estimateTokens(resultStr),
          createdAt: Date.now(),
        });

        agentEvents.emit({
          type: 'tool_call_done',
          sessionId: ctx.streamId,
          payload: {
            activityId,
            toolCallId: callId,
            toolName,
            args: parsedArgs,
            result: transportSafeOutput,
            status,
          },
          timestamp: Date.now(),
        });
      }
    }

    if (!controller.signal.aborted) {
      if (ctx.isLeader) db.updateSession(ctx.chatId, { status: 'completed' });
      db.flushRamToSqlite();
      agentEvents.emit({
        type: 'session_status',
        sessionId: ctx.streamId,
        payload: { status: 'completed', agentId: ctx.agentId },
        timestamp: Date.now(),
      });
    }
  } catch (err: any) {
    if (!controller.signal.aborted) {
      console.error(`[MultiAgent ${ctx.streamId}] Error:`, err);
      if (ctx.isLeader) db.updateSession(ctx.chatId, { status: 'error' });
      db.flushRamToSqlite();
      agentEvents.emit({
        type: 'error',
        sessionId: ctx.streamId,
        payload: { message: err?.message || String(err) },
        timestamp: Date.now(),
      });
      agentEvents.emit({
        type: 'session_status',
        sessionId: ctx.streamId,
        payload: { status: 'error', agentId: ctx.agentId },
        timestamp: Date.now(),
      });
    }
  } finally {
    activeControllers.delete(ctx.streamId);
    db.setStreamActive(ctx.streamId, false);
    db.flushRamToSqlite();
  }
}
