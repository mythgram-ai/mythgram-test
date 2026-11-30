import fs from 'node:fs/promises';
import path from 'node:path';
import { db } from '../db/index.js';
import { MultiAgentTeam, MultiAgentPersona, memberStreamId } from './store.js';
import { buildMemberSystemPrompt } from './prompt.js';
import {
  appendMultiAgentUserMessage,
  generateMultiAgentId,
  runMultiAgentTurn,
  isMultiAgentStreamRunning,
} from './engine.js';
import { agentEvents } from '../agents/agent.js';
import type { ContextManagementMode } from '../context/index.js';

export interface TeamRunContext {
  team: MultiAgentTeam;
  sessionId: string;
  workspace: string;
  providerId: string;
  modelId: string;
  contextMode?: ContextManagementMode;
  signal?: AbortSignal;
}

export function teamToolNames(team: MultiAgentTeam): string[] {
  return ['hand_off_to_team_member', 'hand_off_to_team_leader', 'list_team_members', 'read_team_member_output'];
}

/** Emits a transcript event so the team chat shows the hand-off. */
export function emitHandoffEvent(
  ctx: TeamRunContext,
  from: string,
  to: string,
  task: string,
  direction: 'to_member' | 'to_leader'
) {
  agentEvents.emit({
    type: 'multi_agent_handoff',
    sessionId: ctx.sessionId,
    payload: { from, to, task, direction, sessionId: ctx.sessionId },
    timestamp: Date.now(),
  } as any);
}

/**
 * Runs a team member (`src/multi-agent/member-agent.ts`).
 * The member is a full Mythgram agent: every tool (minus none), the same LLM provider
 * as the user's main agent, its own SQLite-backed chat stream and context compaction.
 */
export async function runMemberTurn(
  ctx: TeamRunContext,
  persona: MultiAgentPersona,
  task: string,
  options: { basePrompt: string; recordUserMessage?: boolean }
): Promise<string> {
  const streamId = memberStreamId(ctx.sessionId, persona.id);
  if (isMultiAgentStreamRunning(streamId)) {
    return `Team member "${persona.name}" is already working on another task. Try again when it is idle.`;
  }

  if (options.recordUserMessage !== false) {
    appendMultiAgentUserMessage(streamId, task);
  }

  const systemPrompt = buildMemberSystemPrompt({
    basePrompt: options.basePrompt,
    team: ctx.team,
    persona,
    workspace: ctx.workspace,
  });

  const allowedTools =
    persona.tools.length > 0
      ? Array.from(new Set([...persona.tools, ...teamToolNames(ctx.team)]))
      : undefined;

  const result = await runMultiAgentTurn({
    streamId,
    sessionId: ctx.sessionId,
    teamId: ctx.team.id,
    teamName: ctx.team.name,
    personaName: persona.name,
    agentLabel: `Team Member: ${persona.name}`,
    workspace: ctx.workspace,
    providerId: ctx.providerId,
    modelId: ctx.modelId,
    systemPrompt,
    allowedTools,
    contextMode: ctx.contextMode,
    signal: ctx.signal,
    executeTool: async (toolName, args, toolCtx) => {
      const { executeNativeTool } = await import('../tools/index.js');
      const { createMultiAgentToolHandlers } = await import('./leader-agent.js');
      const handlers = await createMultiAgentToolHandlers(ctx, persona);
      return executeNativeTool(toolName, args, {
        sessionId: toolCtx.streamId,
        workspace: toolCtx.workspace,
        visionSupport: toolCtx.visionSupport,
        signal: toolCtx.signal,
        onVisionAttachment: toolCtx.onVisionAttachment,
        multiAgent: handlers,
      });
    },
  });

  if (result.error) return `Team member "${persona.name}" failed: ${result.error}`;
  return (
    result.finalText.trim() ||
    (result.aborted
      ? `Team member "${persona.name}" was stopped before finishing.`
      : `Team member "${persona.name}" completed the task with no final message.`)
  );
}

/** Writes the background hand-off report file so the leader can read it later. */
export async function writeMemberOutputFile(params: {
  runId: string;
  personaName: string;
  task: string;
  status: string;
  output: string;
}): Promise<string> {
  const { getDataDir } = await import('../datadir/index.js');
  const dir = getDataDir().multiAgentOutputsDir;
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${params.runId}_${params.personaName.replace(/[^a-z0-9-_]+/gi, '-')}.md`);
  const body = `# Multi-Agent Hand-off: ${params.personaName}\n- **Run ID**: ${params.runId}\n- **Status**: ${params.status}\n- **Updated**: ${new Date().toISOString()}\n\n## Task\n${params.task}\n\n## Final Output\n${params.output}\n`;
  await fs.writeFile(filePath, body, 'utf-8');
  return filePath;
}

/** Persists a hand-off run so background work can be read later. */
export function recordHandoffRun(params: {
  runId: string;
  sessionId: string;
  toolCallId: string;
  personaName: string;
  task: string;
  status: 'running' | 'completed' | 'aborted' | 'error';
  finalOutput: string;
  outputFilePath?: string;
}) {
  const existing = db.getSubAgentRun(params.runId);
  const now = Date.now();
  db.upsertSubAgentRun({
    id: params.runId,
    parent_session_id: params.sessionId,
    parent_tool_call_id: params.toolCallId,
    agent_name: params.personaName,
    task: params.task,
    status: params.status,
    final_output: params.finalOutput,
    output_file_path: params.outputFilePath,
    created_at: existing?.created_at || now,
    updated_at: now,
  });
}

export function newHandoffRunId(): string {
  return generateMultiAgentId('mahandoff');
}
