import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  db,
  MessageRow,
  MultiAgentRole,
  MultiAgentThreadRow,
} from '../db/index.js';
import { getProviderRuntimeCredentials } from '../providers/index.js';
// NOTE: `../tools/index.js` must be imported lazily inside the run loop. It imports the
// multi-agent tool registry, which imports this engine, so a static import here would create
// a circular module graph (`tools/index` -> `registry` -> `engine` -> `tools/index`) and
// leave `ALL_MULTI_AGENT_TOOLS` uninitialised for direct tool imports.
type ToolsModule = typeof import('../tools/index.js');
let toolsModulePromise: Promise<ToolsModule> | null = null;
function loadToolsModule(): Promise<ToolsModule> {
  if (!toolsModulePromise) toolsModulePromise = import('../tools/index.js');
  return toolsModulePromise;
}
import { agentEvents, streamChatCompletionWithRetry } from '../agents/agent.js';
import { prepareManagedAgentContext } from '../context/index.js';
import { leaderAgentId, getMultiAgentSettings } from './index.js';
import type { MultiAgentQueueRow } from '../db/index.js';
import {
  AgentRef,
  drainQueue,
  emit,
  enqueueForAgent,
  generateId,
  getThreadForAgent,
  listAgentRefs,
  markQueueDelivered,
  recordConversation,
  resolveAgentRef,
  sanitizeToolResultForTransport,
} from './events.js';
import { getLeaderToolNames, getMemberToolNames } from './tools/registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ==================== RUN REGISTRY ====================

interface RunningAgent {
  controller: AbortController;
  teamId: string;
  agentId: string;
  role: MultiAgentRole;
}

/** Maximum ReAct iterations per single agent run (runaway-loop safety guard). */
const MAX_AGENT_ITERATIONS = 200;
/** Maximum pending inbox messages per agent before the oldest are dropped. */
const MAX_QUEUE_PER_AGENT = 100;

/** Map of `${teamId}::${agentId}` -> live run. */
const runningAgents = new Map<string, RunningAgent>();
/** Map of `${teamId}::${agentId}` -> queued signal that more input arrived mid-run. */
const pendingFollowUps = new Set<string>();

function runKey(teamId: string, agentId: string): string {
  return `${teamId}::${agentId}`;
}

export function isAgentRunning(teamId: string, agentId: string): boolean {
  return runningAgents.has(runKey(teamId, agentId));
}

export function isLeaderRunning(teamId: string): boolean {
  return isAgentRunning(teamId, leaderAgentId(teamId));
}

export function abortAgentRun(teamId: string, agentId: string): boolean {
  const key = runKey(teamId, agentId);
  const entry = runningAgents.get(key);
  if (!entry) return false;
  entry.controller.abort();
  runningAgents.delete(key);
  pendingFollowUps.delete(key);
  const thread = getThreadForAgent(teamId, agentId);
  if (thread) {
    db.updateMultiAgentThreadStatus(thread.id, 'aborted');
    agentEvents.emit({
      type: 'session_status',
      sessionId: thread.id,
      payload: { status: 'aborted' },
      timestamp: Date.now(),
    });
  }
  return true;
}

export function abortTeamRuns(teamId: string): void {
  for (const [key, entry] of runningAgents.entries()) {
    if (entry.teamId !== teamId) continue;
    try {
      entry.controller.abort();
    } catch {
      // ignore
    }
    runningAgents.delete(key);
    pendingFollowUps.delete(key);
  }
}

// ==================== PROMPTS ====================

interface AgentSystemPromptParams {
  teamName: string;
  agentRef: AgentRef;
  basePrompt: string;
  workspace: string;
  roster: ReturnType<typeof listAgentRefs>;
  agentToAgentEnabled: boolean;
  role: MultiAgentRole;
}

async function buildMultiAgentSystemPrompt(
  params: AgentSystemPromptParams
): Promise<string> {
  const { teamName, agentRef, basePrompt, workspace, roster, agentToAgentEnabled, role } =
    params;

  const rosterLines = roster
    .map(
      (r) =>
        `- ${r.name} (agent_id: \`${r.agentId}\`, role: ${r.role})`
    )
    .join('\n');

  let base: string;
  try {
    const raw = await fs.readFile(path.join(__dirname, 'prompt', 'multi-agent.md'), 'utf-8');
    base = raw;
  } catch {
    base = '# Mythgram Multi-Agent Team\nYou are part of a coordinated multi-agent team.';
  }

  const roleRules =
    role === 'leader'
      ? `## Your role: Team Leader
- You own the user conversation for this team and the overall objective.
- Delegate concrete work to your team members with \`delegate_task_or_send_message\`. Independent tasks may be delegated in parallel; never delegate dependent work before its inputs exist.
- Use \`list_agent_team_members\` to see the roster (IDs, roles, descriptions) and \`get_team_members_status\` to check who is working, idle, or done before you delegate or decide next steps.
- When asked how the team is doing, monitoring status also delivers any queued member reports, so you always see fresh results.
- Members report task completion and can ask questions back to you; when a member reports, treat it as authoritative new context and continue the plan.${agentToAgentEnabled ? '\n- Agent-to-agent messaging is enabled: you may also use `send_message_to_team` to coordinate peers and members.' : ''}`
      : `## Your role: Team Member
- You execute the tasks the team leader delegates to you in this conversation, using all of your tools to fully complete the work.
- When a task is complete (or if you need clarification), report back with \`message_team_leader\`. Provide your name and a clear, self-contained report: what you did, key results/file paths, and anything the leader must know.
- Use \`list_agent_team_members\` to see the roster when you need to reference the team.${agentToAgentEnabled ? '\n- Agent-to-agent messaging is enabled: you may use `send_message_to_team` to coordinate directly with other team members.' : ''}`;

  return `${base}

## Team
- Team: ${teamName}
- You are: ${agentRef.name} (agent_id: \`${agentRef.agentId}\`, role: ${role})
- Active workspace root: ${workspace}

## Roster
${rosterLines}

${roleRules}

## Runtime rules
- Always use ABSOLUTE file paths starting with "/".
- Use native tool calls only. Never print tool calls as text.
- Work autonomously until your current objective is fully complete, then respond with a concise final summary for the user/leader.

## Agent instructions
${basePrompt}`;
}

// ==================== CONTEXT BUILDING ====================

function rowsToApiMessages(rows: MessageRow[]): any[] {
  return rows
    .filter((row) => row.role !== 'system')
    .map((row) => {
      if (row.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: row.tool_call_id || '',
          name: row.name,
          content: row.content || '',
        };
      }
      if (row.role === 'assistant') {
        const msg: any = { role: 'assistant', content: row.content || null };
        if (row.tool_calls) {
          try {
            const parsed = JSON.parse(row.tool_calls);
            if (Array.isArray(parsed) && parsed.length > 0) msg.tool_calls = parsed;
          } catch {
            // ignore
          }
        }
        return msg;
      }
      return { role: row.role, content: row.content || '' };
    });
}

// ==================== DELIVERY ====================

export interface DeliverOptions {
  teamId: string;
  from: AgentRef;
  to: AgentRef;
  kind: 'task' | 'message' | 'report' | 'peer';
  content: string;
  /** When true, run the recipient if it is idle (used for task delegation). */
  triggerRecipient: boolean;
}

export interface DeliverResult {
  delivered: 'now' | 'queued' | 'running' | 'failed';
  reason?: string;
}

/**
 * Delivers a message from one agent to another.
 *
 * - Recipient idle  -> the message is recorded and the recipient starts running on it.
 * - Recipient busy  -> the message is queued in the recipient's inbox and delivered the
 *   next time it idles (or when it checks status), so a running agent never loses input.
 */
export function deliverToAgent(opts: DeliverOptions): DeliverResult {
  const { teamId, from, to, kind, content, triggerRecipient } = opts;

  const toThread = getThreadForAgent(teamId, to.agentId);
  if (!toThread) {
    return { delivered: 'failed', reason: `Unknown agent "${to.name}".` };
  }

  const busy = isAgentRunning(teamId, to.agentId);

  if (busy) {
    // Never interrupt a running agent: queue and let it drain on idle/status-check.
    const pending = db.listPendingMultiAgentQueue(teamId, to.agentId).length;
    if (pending >= MAX_QUEUE_PER_AGENT) {
      return {
        delivered: 'failed',
        reason: `${to.name} has too many queued messages (${pending}). Wait until it processes its inbox.`,
      };
    }
    enqueueForAgent({ teamId, to, from, kind, content });
    return { delivered: 'queued' };
  }

  // Record the incoming message into the recipient thread, then (optionally) start it.
  recordConversation({
    teamId,
    toThreadId: toThread.id,
    from,
    to,
    kind,
    content,
  });
  postUserMessage(toThread.id, content, kind, from);

  if (triggerRecipient) {
    startAgentRun({ teamId, agent: to, trigger: kind === 'task' ? 'task' : 'message' });
  }

  return { delivered: 'now' };
}

/** Writes an inbound agent message into a thread's LLM context as a user-role turn. */
function postUserMessage(
  threadId: string,
  content: string,
  kind: string,
  from: AgentRef
) {
  const header =
    kind === 'task'
      ? `Task from ${from.name} (team leader)`
      : kind === 'report'
      ? `Report from teammate ${from.name}`
      : kind === 'peer'
      ? `Message from teammate ${from.name}`
      : `Message from ${from.name}`;
  const body = `[${header}]\n\n${content}`;
  db.createOrUpdateRamMessage({
    id: generateId('mamsg'),
    sessionId: threadId,
    role: 'user',
    content: body,
    tokens: Math.ceil(body.length / 4),
    createdAt: Date.now(),
  });
  db.flushRamToSqlite();
}

// ==================== TASK / REPORT HELPERS (used by tools) ====================

export interface DelegateTarget {
  agentId: string;
  message: string;
}

/** Leader delegating tasks to members (or any agent when agent-to-agent is on). */
export function delegate(teamId: string, fromAgentId: string, targets: DelegateTarget[]): {
  results: Array<{ agent_id: string; agent_name: string; status: DeliverResult['delivered']; reason?: string }>;
} {
  const from = resolveAgentRef(teamId, fromAgentId);
  if (!from) throw new Error('Sending agent not found in this team.');
  const results: Array<{ agent_id: string; agent_name: string; status: DeliverResult['delivered']; reason?: string }> = [];
  for (const target of targets) {
    const to = resolveAgentRef(teamId, target.agentId);
    if (!to) {
      results.push({
        agent_id: target.agentId,
        agent_name: target.agentId,
        status: 'failed',
        reason: 'Unknown agent_id in this team.',
      });
      continue;
    }
    const res = deliverToAgent({
      teamId,
      from,
      to,
      kind: 'task',
      content: target.message,
      triggerRecipient: true,
    });
    results.push({
      agent_id: to.agentId,
      agent_name: to.name,
      status: res.delivered,
      reason: res.reason,
    });
  }
  return { results };
}

/**
 * Member (or peer) sending a report/message to another agent. Reports always target the
 * leader. If the recipient is busy the message is queued and the member gets an immediate
 * acknowledgement instead of blocking.
 */
export function sendReport(
  teamId: string,
  fromAgentId: string,
  toAgentId: string,
  kind: 'report' | 'message' | 'peer',
  content: string
): DeliverResult {
  const from = resolveAgentRef(teamId, fromAgentId);
  if (!from) throw new Error('Sending agent not found in this team.');
  const to = resolveAgentRef(teamId, toAgentId);
  if (!to) return { delivered: 'failed', reason: 'Unknown recipient agent_id.' };

  return deliverToAgent({
    teamId,
    from,
    to,
    kind,
    content,
    // A report/message to an idle recipient wakes it so it acts on the new context;
    // a busy recipient keeps the message queued instead.
    triggerRecipient: true,
  });
}

export interface AgentStatusSnapshot {
  agent_id: string;
  name: string;
  role: MultiAgentRole;
  status:
    | 'working'
    | 'idle'
    | 'waiting'
    | 'completed'
    | 'failed'
    | 'aborted'
    | 'unknown';
  queued_messages: number;
  last_activity_at: number | null;
  summary?: string;
}

export function getAgentStatus(
  teamId: string,
  agentId: string
): AgentStatusSnapshot {
  const ref = resolveAgentRef(teamId, agentId);
  if (!ref) {
    return {
      agent_id: agentId,
      name: agentId,
      role: 'member',
      status: 'unknown',
      queued_messages: 0,
      last_activity_at: null,
    };
  }
  const thread = getThreadForAgent(teamId, agentId);
  const queued = db.listPendingMultiAgentQueue(teamId, agentId).length;
  let status: AgentStatusSnapshot['status'] = 'unknown';
  if (isAgentRunning(teamId, agentId)) {
    status = 'working';
  } else if (thread) {
    switch (thread.status) {
      case 'running':
        status = 'working';
        break;
      case 'idle':
        status = queued > 0 ? 'waiting' : 'idle';
        break;
      case 'completed':
        status = queued > 0 ? 'waiting' : 'completed';
        break;
      case 'error':
        status = 'failed';
        break;
      case 'aborted':
        status = 'aborted';
        break;
    }
  }
  return {
    agent_id: agentId,
    name: ref.name,
    role: ref.role,
    status,
    queued_messages: queued,
    last_activity_at: thread?.updated_at ?? null,
  };
}

/**
 * Drains the inbox of a running agent (normally the leader) directly into a status-check
 * result. The queued reports are removed from the queue and returned as one combined block so
 * the leader sees them in the same turn that asked for status — exactly like a normal delivery,
 * but without waiting for the current turn to end.
 */
export function consumeQueuedInputForStatusCheck(
  teamId: string,
  agentId: string
): { items: MultiAgentQueueRow[]; block: string } {
  const { items, block } = drainQueue(teamId, agentId);
  if (items.length === 0) return { items, block: '' };
  markQueueDelivered(items);

  const thread = getThreadForAgent(teamId, agentId);
  if (thread) {
    const from: AgentRef = {
      agentId: items[0].from_agent_id,
      name: items[0].from_agent_name,
      role: items[0].from_agent_role,
    };
    // Record the delivery in the team activity log for the dashboard, but do NOT post it as a
    // chat message: the content already goes back to the model through the tool result.
    recordConversation({
      teamId,
      toThreadId: thread.id,
      from,
      to: { agentId, name: getAgentStatus(teamId, agentId).name, role: 'leader' },
      kind: items[0].kind,
      content: block,
    });
    emit(teamId, 'queue_delivered_to_tool', {
      agentId,
      ids: items.map((item) => item.id),
      count: items.length,
    });
  }

  return { items, block };
}

// ==================== MAIN RUN LOOP ====================

export interface StartAgentRunParams {
  teamId: string;
  agent: AgentRef;
  trigger?: 'user' | 'task' | 'message';
  sendMyContext?: boolean;
}

/**
 * Starts (or joins) a run for a single team agent. The agent's conversation lives in its
 * own thread, so refresh, teammates, and the UI can replay it like a normal chat.
 */
export function startAgentRun(params: StartAgentRunParams): void {
  const { teamId, agent } = params;
  const key = runKey(teamId, agent.agentId);

  if (runningAgents.has(key)) {
    // Already working: signal that more input arrived so the loop drains it before exiting.
    pendingFollowUps.add(key);
    return;
  }

  setImmediate(() => {
    void runAgentLoop(params).catch((err) => {
      console.error(`[MultiAgent] Agent ${agent.name} run failed:`, err);
    });
  });
}

async function runAgentLoop(params: StartAgentRunParams): Promise<void> {
  const { teamId, agent } = params;
  const key = runKey(teamId, agent.agentId);

  const team = db.getMultiAgentTeam(teamId);
  if (!team) return;
  const thread = getThreadForAgent(teamId, agent.agentId);
  if (!thread) return;

  if (runningAgents.has(key)) {
    pendingFollowUps.add(key);
    return;
  }

  const controller = new AbortController();
  runningAgents.set(key, { controller, teamId, agentId: agent.agentId, role: agent.role });
  db.setStreamActive(thread.id, true);
  db.updateMultiAgentThreadStatus(thread.id, 'running');

  agentEvents.emit({
    type: 'session_status',
    sessionId: thread.id,
    payload: { status: 'running', agentId: agent.agentId },
    timestamp: Date.now(),
  });
  agentEvents.emit({
    type: 'multi_agent_status' as any,
    sessionId: thread.id,
    payload: { teamId, agentId: agent.agentId, agentName: agent.name, status: 'working' },
    timestamp: Date.now(),
  });

  const workspace = db.getSetting('default_workspace', '') || process.cwd();
  const providerId =
    db.getSetting('active_provider', 'pollinations') || 'pollinations';
  const modelId = db.getSetting('active_model', 'openai') || 'openai';
  const reasoningEffort = db.getSetting('reasoning_effort', 'default');

  const toolsModule = await loadToolsModule();
  const baseToolNames = toolsModule.getAllNativeToolNames();
  const tools =
    agent.role === 'leader'
      ? getLeaderToolNames(baseToolNames)
      : getMemberToolNames(baseToolNames);

  const abortAndExit = () => controller.signal.aborted;

  try {
    let iterations = 0;
    // Drain pre-existing inbox before the first LLM turn so nothing is stale.
    while (!abortAndExit()) {
      iterations++;
      if (iterations > MAX_AGENT_ITERATIONS) {
        // Safety guard: a misbehaving model must not loop forever or flood the queue.
        console.warn(
          `[MultiAgent] ${agent.name} hit the iteration cap (${MAX_AGENT_ITERATIONS}); stopping.`
        );
        break;
      }

      // Deliver any queued inbox messages for this agent as one combined user turn.
      const { items, block } = drainQueue(teamId, agent.agentId);
      if (items.length > 0) {
        recordConversation({
          teamId,
          toThreadId: thread.id,
          from: { agentId: items[0].from_agent_id, name: items[0].from_agent_name, role: items[0].from_agent_role },
          to: agent,
          kind: items[0].kind,
          content: block,
        });
        postUserMessage(thread.id, block, items[0].kind, {
          agentId: items[0].from_agent_id,
          name: items[0].from_agent_name,
          role: items[0].from_agent_role,
        });
        markQueueDelivered(items);
      }

      const creds = getProviderRuntimeCredentials(providerId, modelId);
      const systemPrompt = await buildMultiAgentSystemPrompt({
        teamName: team.name,
        agentRef: agent,
        basePrompt:
          agent.role === 'leader'
            ? team.leader_system_prompt
            : db.getMultiAgentMember(agent.agentId)?.system_prompt || '',
        workspace,
        roster: listAgentRefs(teamId),
        agentToAgentEnabled: getMultiAgentSettings().agentToAgent,
        role: agent.role,
      });

      const historyRows = db.getSessionMessages(thread.id);

      const managed = await prepareManagedAgentContext({
        sessionId: thread.id,
        targetId: thread.id,
        scope: 'multi_agent',
        agentName: agent.name,
        providerId,
        modelId,
        contextWindow: creds.contextWindow,
        systemPrompt,
        historyRows,
        signal: controller.signal,
      });

      if (abortAndExit()) break;

      const apiMessages: any[] = managed.apiMessages;
      db.updateMultiAgentThreadStatus(thread.id, 'running', managed.totalContextTokens);

      agentEvents.emit({
        type: 'context_usage',
        sessionId: thread.id,
        payload: {
          contextTokens: managed.totalContextTokens,
          contextWindow: creds.contextWindow,
        },
        timestamp: Date.now(),
      });

      const toolsList = toolsModule.getOpenAIToolsList(true, tools);
      const assistantMsgId = generateId('mamsg');
      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: thread.id,
        role: 'assistant',
        content: '',
        reasoning: '',
        tokens: 0,
        createdAt: Date.now(),
      });
      agentEvents.emit({
        type: 'assistant_start',
        sessionId: thread.id,
        payload: { messageId: assistantMsgId },
        timestamp: Date.now(),
      });

      const streamResult = await streamChatCompletionWithRetry({
        sessionId: thread.id,
        assistantMsgId,
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        headers: creds.headers,
        model: modelId,
        messages: apiMessages,
        tools: toolsList,
        reasoningEffort,
        signal: controller.signal,
      });

      if (abortAndExit()) break;

      const toolCalls = streamResult.toolCalls || [];
      db.createOrUpdateRamMessage({
        id: assistantMsgId,
        sessionId: thread.id,
        role: 'assistant',
        content: streamResult.content,
        reasoning: streamResult.reasoning,
        toolCallsJson: toolCalls.length > 0 ? JSON.stringify(toolCalls) : undefined,
        tokens: Math.ceil((streamResult.content + streamResult.reasoning).length / 4),
      });
      agentEvents.emit({
        type: 'assistant_done',
        sessionId: thread.id,
        payload: {
          messageId: assistantMsgId,
          content: streamResult.content,
          reasoning: streamResult.reasoning,
          toolCalls,
        },
        timestamp: Date.now(),
      });

      if (toolCalls.length === 0) {
        break;
      }

      for (const tc of toolCalls) {
        if (abortAndExit()) break;
        await executeNativeToolCall(thread, agent, teamId, tc, controller.signal);
      }
    }

    // One final inbox drain so messages that arrived right at the end are not stranded.
    if (!abortAndExit()) {
      const { items, block } = drainQueue(teamId, agent.agentId);
      if (items.length > 0) {
        markQueueDelivered(items);
        // Only re-enter the loop when there is genuinely new input to act on.
        pendingFollowUps.add(key);
        recordConversation({
          teamId,
          toThreadId: thread.id,
          from: { agentId: items[0].from_agent_id, name: items[0].from_agent_name, role: items[0].from_agent_role },
          to: agent,
          kind: items[0].kind,
          content: block,
        });
        postUserMessage(thread.id, block, items[0].kind, {
          agentId: items[0].from_agent_id,
          name: items[0].from_agent_name,
          role: items[0].from_agent_role,
        });
      }
    }

    // If more input arrived during this run, continue instead of stopping.
    if (!abortAndExit() && pendingFollowUps.has(key)) {
      pendingFollowUps.delete(key);
      // Finish this run cleanly, then start a fresh one to process follow-ups.
      if (runningAgents.has(key)) {
        runningAgents.delete(key);
        db.setStreamActive(thread.id, false);
      }
      db.updateMultiAgentThreadStatus(thread.id, 'idle');
      agentEvents.emit({
        type: 'session_status',
        sessionId: thread.id,
        payload: { status: 'completed', agentId: agent.agentId },
        timestamp: Date.now(),
      });
      startAgentRun({ teamId, agent, trigger: 'message' });
      return;
    }

    if (!abortAndExit()) {
      db.updateMultiAgentThreadStatus(thread.id, 'completed');
      db.flushRamToSqlite();
      agentEvents.emit({
        type: 'session_status',
        sessionId: thread.id,
        payload: { status: 'completed', agentId: agent.agentId },
        timestamp: Date.now(),
      });
      agentEvents.emit({
        type: 'multi_agent_status' as any,
        sessionId: thread.id,
        payload: { teamId, agentId: agent.agentId, agentName: agent.name, status: 'idle' },
        timestamp: Date.now(),
      });
    }
  } catch (err: any) {
    if (!abortAndExit()) {
      const message = err?.message || String(err);
      console.error(`[MultiAgent] Error in ${agent.name}:`, message);
      db.updateMultiAgentThreadStatus(thread.id, 'error');
      db.flushRamToSqlite();
      agentEvents.emit({
        type: 'error',
        sessionId: thread.id,
        payload: { message },
        timestamp: Date.now(),
      });
      agentEvents.emit({
        type: 'session_status',
        sessionId: thread.id,
        payload: { status: 'error', agentId: agent.agentId },
        timestamp: Date.now(),
      });
    }
  } finally {
    runningAgents.delete(key);
    pendingFollowUps.delete(key);
    db.setStreamActive(thread.id, false);
    db.flushRamToSqlite();
  }
}

async function executeNativeToolCall(
  thread: MultiAgentThreadRow,
  agent: AgentRef,
  teamId: string,
  tc: any,
  signal: AbortSignal
) {
  const callId = tc.id || generateId('macall');
  const toolName = tc.function?.name || '';
  const rawArgs = tc.function?.arguments || '{}';
  let parsedArgs: any = {};
  try {
    parsedArgs = JSON.parse(rawArgs);
  } catch {
    parsedArgs = {};
  }

  const activityId = generateId('maact');
  const startedAt = Date.now();
  db.upsertToolActivity({
    id: activityId,
    session_id: thread.id,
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
    sessionId: thread.id,
    payload: { activityId, toolCallId: callId, toolName, args: parsedArgs },
    timestamp: startedAt,
  });

  const toolsModuleForCall = await loadToolsModule();
  let toolOutput: any;
  let status: 'completed' | 'error' = 'completed';
  try {
    toolOutput = await toolsModuleForCall.executeNativeTool(toolName, parsedArgs, {
      sessionId: thread.id,
      toolCallId: callId,
      activityId,
      workspace: db.getSetting('default_workspace', '') || process.cwd(),
      visionSupport: true,
      signal,
      multiAgent: {
        teamId,
        agentId: agent.agentId,
        agentRole: agent.role,
      },
      // Tag UI actions with the agent so the shared chat page can focus the right agent.
      onUiAction: (action) => {
        agentEvents.emit({
          type: 'ui_action',
          sessionId: thread.id,
          payload: { ...action, agentId: agent.agentId, teamId },
          timestamp: Date.now(),
        });
      },
    });
  } catch (toolErr: any) {
    status = 'error';
    toolOutput = { error: true, message: toolErr?.message || String(toolErr) };
  }

  const safe = sanitizeToolResultForTransport(toolOutput);
  const resultStr = JSON.stringify(safe ?? { success: true });
  db.upsertToolActivity({
    id: activityId,
    session_id: thread.id,
    tool_call_id: callId,
    tool_name: toolName,
    args_json: JSON.stringify(parsedArgs),
    result_json: resultStr,
    status,
    created_at: startedAt,
    updated_at: Date.now(),
  });
  db.createOrUpdateRamMessage({
    id: generateId('mamsg'),
    sessionId: thread.id,
    role: 'tool',
    name: toolName,
    toolCallId: callId,
    content: resultStr,
    tokens: Math.ceil(resultStr.length / 4),
    createdAt: Date.now(),
  });
  agentEvents.emit({
    type: 'tool_call_done',
    sessionId: thread.id,
    payload: {
      activityId,
      toolCallId: callId,
      toolName,
      args: parsedArgs,
      result: safe,
      status,
    },
    timestamp: Date.now(),
  });
}