import { db } from '../db/index.js';
import { getProviderRuntimeCredentials } from '../providers/index.js';
import { getOpenAIToolsList, executeNativeTool } from '../tools/index.js';
import { prepareManagedAgentContext } from '../context/index.js';
import { streamChatCompletionWithRetry } from '../agents/agent.js';
import { noteUserInput } from '../memory/agent/index.js';
import type { AgentTeamMemberRow } from '../db/index.js';
import {
  getMultiAgentToolDefinitions,
  isMultiAgentToolName,
  executeMultiAgentTool,
  type MultiAgentToolContext,
  type TeamToolRole,
} from './tools/index.js';
import { multiAgentEvents } from './events.js';
import { parseMemberTools, isAgentToAgentEnabledForTeam } from './store.js';
import { db as database } from '../db/index.js';

function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Active AbortControllers keyed by agent id, so a team run can be stopped from the UI. */
const activeAgentControllers = new Map<string, AbortController>();

export function abortTeamAgent(agentId: string): boolean {
  const ctrl = activeAgentControllers.get(agentId);
  if (!ctrl) return false;
  try {
    ctrl.abort();
  } catch {
    // ignore
  }
  return true;
}

export function isTeamAgentRunningLive(agentId: string): boolean {
  return activeAgentControllers.has(agentId);
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function sanitizeToolResultForTransport(result: any): any {
  if (!result || Array.isArray(result) || typeof result !== 'object') return result;
  const copy: any = { ...result };
  if (typeof copy.data_url === 'string' && copy.data_url.length > 500) {
    copy.data_url = '[image_data_attached_as_vision_input]';
  }
  return copy;
}

/** Builds the full system prompt for a leader or member from its stored definition. */
export function buildAgentSystemPrompt(member: AgentTeamMemberRow, workspace: string): string {
  const roleLabel = member.role === 'leader' ? 'Team Leader' : 'Team Member';
  const roster = database
    .listAgentTeamMembers(member.team_id)
    .map(
      (m) =>
        `- ${m.name} (agent_id: ${m.id}) [${m.role === 'leader' ? 'leader' : 'member'}]: ${
          m.description || 'no description'
        }`
    )
    .join('\n');

  const common = `You are "${member.name}", the ${roleLabel} of a multi-agent team inside Mythgram.
Active workspace root: ${workspace}
You are a full, autonomous agent with the exact same tools, capabilities, and runtime as the main Mythgram agent. Never think of yourself as a sub-agent or a temporary helper.

## Your Team Roster
${roster}

## Operating Rules
- Always use ABSOLUTE file paths starting with "/".
- Use native tool calls (function calling) — never print tool calls as text.
- Work autonomously through a ReAct loop (Thought → Action → Observation) until your assigned work is complete.
- Keep working until the task is genuinely finished, then give a clear, complete final answer.${workspace ? '' : ''}`;

  const roleInstructions =
    member.role === 'leader'
      ? `\n\n## Leader Responsibilities
- You own the overall goal. Break it into clear, self-contained tasks and delegate them to the most suitable members using delegate_task_or_send_message.
- You may assign independent tasks to multiple members in a single call for parallel execution. Do not assign dependent tasks simultaneously unless their dependencies are already available.
- Use list_agent_team_members to see who is on your team (id, role, description) and get_team_members_status to monitor them.
- Members report back to you automatically when finished. Their reports may arrive as a queued batch after the current turn; treat those reports as new input and continue driving the work forward.
- Do the work yourself too when that is faster or when no member fits. Finish the task end-to-end and then reply to the user with the final result.`
      : `\n\n## Member Responsibilities
- You receive tasks from the team leader. Execute each assigned task fully and autonomously using your tools.
- When you finish a task or need to ask the leader something, use message_team_leader with your name and a clear report. If the leader is busy, the report is queued and delivered automatically when the leader is free — never block waiting for it.
- Be thorough: do the actual work (read/write files, run commands, verify results) before reporting completion.`;

  return `${common}${roleInstructions}

## Your Assigned Role
${member.system_prompt}`;
}

export interface AgentTurnOptions {
  teamId: string;
  member: AgentTeamMemberRow;
  role: TeamToolRole;
  /** Seed prompt appended as a user message before the ReAct loop runs. */
  seedPrompt?: string;
  /** Extra batch of queued reports to inject at the start (already formatted). */
  queuedReportsText?: string;
  /** Continue an existing conversation instead of seeding a fresh one. */
  continueOnly?: boolean;
  workspace: string;
  signal?: AbortSignal;
}

export interface AgentTurnResult {
  finalOutput: string;
  status: 'completed' | 'aborted' | 'error';
  /** Names of every tool the agent invoked during this turn (for report de-duplication). */
  toolsUsed: string[];
}

/**
 * Runs one ReAct turn for a leader or member agent (`src/multi-agent/engine.ts`).
 *
 * - Uses the same LLM provider/model as the user's main agent.
 * - Uses ONLY the context agent (compaction / sliding) based on the user's selected method.
 *   The memory agent is intentionally not used for multi-agent teams.
 * - Registers the standard toolset PLUS the role-specific multi-agent tools as native
 *   function-calling tools.
 * - Buffers messages in RAM and flushes to SQLite every 2 seconds (shared db layer).
 */
export async function runAgentTurn(opts: AgentTurnOptions): Promise<AgentTurnResult> {
  const { teamId, member, role, workspace } = opts;
  const agentId = member.id;

  const providerId = db.getSetting('active_provider', 'pollinations');
  const modelId = db.getSetting('active_model', 'openai');
  const reasoningEffort = db.getSetting('reasoning_effort', 'default');
  const visionSupportInit = getProviderRuntimeCredentials(providerId, modelId).visionSupport;

  const abortController = new AbortController();
  if (opts.signal) {
    if (opts.signal.aborted) abortController.abort();
    else opts.signal.addEventListener('abort', () => abortController.abort(), { once: true });
  }
  activeAgentControllers.set(agentId, abortController);
  db.setStreamActive(agentId, true);

  // Seed the opening user message(s) for this turn.
  if (opts.queuedReportsText && opts.queuedReportsText.trim()) {
    const reportId = generateId('tusr');
    db.createOrUpdateRamMessage({
      id: reportId,
      sessionId: agentId,
      role: 'user',
      content: opts.queuedReportsText,
      tokens: estimateTokens(opts.queuedReportsText),
      createdAt: Date.now(),
    });
  }
  if (opts.seedPrompt && opts.seedPrompt.trim()) {
    const userMsgId = generateId('tusr');
    db.createOrUpdateRamMessage({
      id: userMsgId,
      sessionId: agentId,
      role: 'user',
      content: opts.seedPrompt,
      tokens: estimateTokens(opts.seedPrompt),
      createdAt: Date.now(),
    });
  }
  db.flushRamToSqlite();

  const pendingVisionQueue: { type: 'image'; mimeType: string; dataUrl: string; filePath: string }[] = [];
  let visionSupported: boolean | null = visionSupportInit;

  // Single-agent tool restriction: if a member has an explicit tool list, honour it.
  const allowedTools = parseMemberTools(member.tools);
  const restrictToAllowed = allowedTools.length > 0;

  let finalAssistantText = '';
  let status: AgentTurnResult['status'] = 'completed';
  const toolsUsed: string[] = [];

  try {
    while (!abortController.signal.aborted) {
      const creds = getProviderRuntimeCredentials(providerId, modelId);
      if (visionSupported === null) visionSupported = creds.visionSupport;

      const systemPrompt = buildAgentSystemPrompt(member, workspace);
      const historyRows = db.getSessionMessages(agentId);

      // Only the context agent is used (no memory agent). Method follows the user's setting.
      const managed = await prepareManagedAgentContext({
        sessionId: teamId,
        targetId: agentId,
        scope: 'sub_agent',
        agentName: `${member.role === 'leader' ? 'Team Leader' : 'Team Member'}: ${member.name}`,
        providerId,
        modelId,
        contextWindow: creds.contextWindow,
        systemPrompt,
        historyRows,
        signal: abortController.signal,
      });
      if (abortController.signal.aborted) break;

      const apiMessages: any[] = managed.apiMessages;

      if (pendingVisionQueue.length > 0 && visionSupported) {
        const parts: any[] = [{ type: 'text', text: 'Attached image(s) from read_image tool:' }];
        while (pendingVisionQueue.length > 0) {
          const item = pendingVisionQueue.shift()!;
          parts.push({ type: 'image_url', image_url: { url: item.dataUrl } });
        }
        apiMessages.push({ role: 'user', content: parts });
      } else {
        pendingVisionQueue.length = 0;
      }

      // All existing tools PLUS role-specific multi-agent tools.
      const baseTools = getOpenAIToolsList(
        visionSupported ?? true,
        restrictToAllowed ? allowedTools : undefined
      );
      const multiTools = getMultiAgentToolDefinitions(
        role,
        teamId,
        isAgentToAgentEnabledForTeam(teamId)
      );
      const toolsList = [...baseTools, ...multiTools];

      const assistantMsgId = generateId('tmsg');
      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: agentId,
        role: 'assistant',
        content: '',
        reasoning: '',
        tokens: 0,
        createdAt: Date.now(),
      });
      multiAgentEvents.emit({
        type: 'assistant_start',
        teamId,
        targetId: agentId,
        payload: { messageId: assistantMsgId, agentId },
        timestamp: Date.now(),
      });

      const streamResult = await streamChatCompletionWithRetry({
        sessionId: agentId,
        assistantMsgId,
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        headers: creds.headers,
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
      if (streamResult.content && streamResult.content.trim()) {
        finalAssistantText = streamResult.content;
      }

      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: agentId,
        role: 'assistant',
        content: streamResult.content,
        reasoning: streamResult.reasoning,
        toolCallsJson: toolCalls.length > 0 ? JSON.stringify(toolCalls) : undefined,
        tokens: estimateTokens(streamResult.content + streamResult.reasoning),
      });
      multiAgentEvents.emit({
        type: 'assistant_done',
        teamId,
        targetId: agentId,
        payload: {
          messageId: assistantMsgId,
          content: streamResult.content,
          reasoning: streamResult.reasoning,
          toolCalls,
        },
        timestamp: Date.now(),
      });

      if (toolCalls.length === 0) break;

      const multiCtx: MultiAgentToolContext = {
        teamId,
        agentId,
        role,
        agentName: member.name,
      };

      for (const tc of toolCalls) {
        if (abortController.signal.aborted) break;

        const callId = tc.id || generateId('tcall');
        const toolName = tc.function?.name || '';
        if (toolName) toolsUsed.push(toolName);
        const rawArgs = tc.function?.arguments || '{}';
        let parsedArgs: any = {};
        try {
          parsedArgs = JSON.parse(rawArgs);
        } catch {
          parsedArgs = {};
        }

        const activityId = generateId('tact');
        const startedAt = Date.now();
        db.upsertToolActivity({
          id: activityId,
          session_id: agentId,
          tool_call_id: callId,
          tool_name: toolName,
          args_json: JSON.stringify(parsedArgs),
          result_json: '',
          status: 'running',
          created_at: startedAt,
          updated_at: startedAt,
        });
        multiAgentEvents.emit({
          type: 'tool_call_start',
          teamId,
          targetId: agentId,
          payload: { activityId, toolCallId: callId, toolName, args: parsedArgs },
          timestamp: startedAt,
        });

        let toolOutputObj: any;
        let toolStatus: 'completed' | 'error' = 'completed';

        try {
          if (isMultiAgentToolName(toolName)) {
            toolOutputObj = await executeMultiAgentTool(toolName, parsedArgs, {
              sessionId: agentId,
              workspace,
              visionSupport: Boolean(visionSupported),
              signal: abortController.signal,
              toolCallId: callId,
              activityId,
            }, multiCtx);
          } else {
            if (restrictToAllowed && !allowedTools.includes(toolName)) {
              throw new Error(
                `Tool "${toolName}" is not enabled for this team member.`
              );
            }
            toolOutputObj = await executeNativeTool(toolName, parsedArgs, {
              sessionId: agentId,
              workspace,
              visionSupport: Boolean(visionSupported),
              signal: abortController.signal,
              toolCallId: callId,
              activityId,
              onVisionAttachment: (att) => pendingVisionQueue.push(att),
              onUiAction: (action) => {
                multiAgentEvents.emit({
                  type: 'ui_action',
                  teamId,
                  targetId: agentId,
                  payload: action,
                  timestamp: Date.now(),
                });
              },
            });
          }
        } catch (toolErr: any) {
          toolStatus = 'error';
          toolOutputObj = { error: true, message: toolErr?.message || String(toolErr) };
        }

        const safe = sanitizeToolResultForTransport(toolOutputObj);
        const resultStr = JSON.stringify(safe);

        db.upsertToolActivity({
          id: activityId,
          session_id: agentId,
          tool_call_id: callId,
          tool_name: toolName,
          args_json: JSON.stringify(parsedArgs),
          result_json: resultStr,
          status: toolStatus,
          created_at: startedAt,
          updated_at: Date.now(),
        });

        const toolMsgId = generateId('ttool');
        db.createOrUpdateRamMessage({
          id: toolMsgId,
          sessionId: agentId,
          role: 'tool',
          name: toolName,
          toolCallId: callId,
          content: resultStr,
          tokens: estimateTokens(resultStr),
          createdAt: Date.now(),
        });

        multiAgentEvents.emit({
          type: 'tool_call_done',
          teamId,
          targetId: agentId,
          payload: {
            activityId,
            toolCallId: callId,
            toolName,
            args: parsedArgs,
            result: safe,
            status: toolStatus,
          },
          timestamp: Date.now(),
        });
      }
    }

    if (abortController.signal.aborted) status = 'aborted';
  } catch (err: any) {
    if (!abortController.signal.aborted) {
      status = 'error';
      const message = err?.message || String(err);
      multiAgentEvents.emit({
        type: 'error',
        teamId,
        targetId: agentId,
        payload: { message },
        timestamp: Date.now(),
      });
    } else {
      status = 'aborted';
    }
  } finally {
    activeAgentControllers.delete(agentId);
    db.setStreamActive(agentId, false);
    db.flushRamToSqlite();
  }

  return {
    finalOutput: finalAssistantText.trim(),
    status,
    toolsUsed,
  };
}

export { estimateTokens, generateId };
export { db as teamDb };