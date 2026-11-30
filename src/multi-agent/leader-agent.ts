import { db } from '../db/index.js';
import {
  MultiAgentTeam,
  MultiAgentPersona,
  findTeamPersona,
  memberStreamId,
} from './store.js';
import { buildLeaderSystemPrompt } from './prompt.js';
import {
  appendMultiAgentUserMessage,
  generateMultiAgentId,
  runMultiAgentTurn,
  isMultiAgentStreamRunning,
} from './engine.js';
import {
  TeamRunContext,
  emitHandoffEvent,
  newHandoffRunId,
  recordHandoffRun,
  runMemberTurn,
  teamToolNames,
  writeMemberOutputFile,
} from './member-agent.js';
import type { MultiAgentToolHandlers } from '../tools/types.js';

/**
 * Builds the hand-off tool handlers exposed to the leader/member running the turn.
 * A leader can hand off to any member; a member can hand off to another member or
 * escalate to the leader.
 */
export async function createMultiAgentToolHandlers(
  ctx: TeamRunContext,
  currentPersona: MultiAgentPersona | null
): Promise<MultiAgentToolHandlers> {
  const isLeader = !currentPersona || currentPersona.id === ctx.team.leader.id;

  const handOffToMember: MultiAgentToolHandlers['handOffToMember'] = async ({
    member_name,
    task,
    wait_for_output,
  }) => {
    const found = findTeamPersona(ctx.team, String(member_name || ''));
    if (!found || found.isLeader) {
      return {
        success: false,
        error: `Team member "${member_name}" not found. Available members: ${
          ctx.team.members.map((m) => m.name).join(', ') || '(none)'
        }`,
      };
    }
    const member = found.persona;
    const cleanTask = String(task || '').trim();
    if (!cleanTask) return { success: false, error: 'task is required.' };

    emitHandoffEvent(
      ctx,
      currentPersona?.name || ctx.team.leader.name,
      member.name,
      cleanTask,
      'to_member'
    );

    const wait = wait_for_output !== false;
    if (wait) {
      const output = await runMemberTurn(ctx, member, cleanTask, { basePrompt: '' });
      return {
        success: true,
        member: member.name,
        status: 'completed',
        output,
        stream_id: memberStreamId(ctx.sessionId, member.id),
      };
    }

    const runId = newHandoffRunId();
    recordHandoffRun({
      runId,
      sessionId: ctx.sessionId,
      toolCallId: '',
      personaName: member.name,
      task: cleanTask,
      status: 'running',
      finalOutput: '',
    });
    const outputFilePath = await writeMemberOutputFile({
      runId,
      personaName: member.name,
      task: cleanTask,
      status: 'running',
      output:
        'The hand-off is running in the background. Read this file again later with read_team_member_output.',
    });
    recordHandoffRun({
      runId,
      sessionId: ctx.sessionId,
      toolCallId: '',
      personaName: member.name,
      task: cleanTask,
      status: 'running',
      finalOutput: '',
      outputFilePath,
    });

    const backgroundCtx: TeamRunContext = {
      ...ctx,
      signal: undefined,
    };
    setImmediate(async () => {
      try {
        const { buildMemberSystemPrompt } = await import('./prompt.js');
        const { runMultiAgentTurn: run } = await import('./engine.js');
        const streamId = memberStreamId(ctx.sessionId, member.id);
        appendMultiAgentUserMessage(streamId, cleanTask);
        const handlers = await createMultiAgentToolHandlers(backgroundCtx, member);
        const { executeNativeTool } = await import('../tools/index.js');
        const { loadMultiAgentBasePrompt } = await import('./prompt.js');
        const basePrompt = await loadMultiAgentBasePrompt(ctx.workspace);
        const result = await run({
          streamId,
          sessionId: ctx.sessionId,
          teamId: ctx.team.id,
          teamName: ctx.team.name,
          personaName: member.name,
          agentLabel: `Team Member: ${member.name}`,
          workspace: ctx.workspace,
          providerId: ctx.providerId,
          modelId: ctx.modelId,
          systemPrompt: buildMemberSystemPrompt({
            basePrompt,
            team: ctx.team,
            persona: member,
            workspace: ctx.workspace,
          }),
          allowedTools:
            member.tools.length > 0
              ? Array.from(new Set([...member.tools, ...teamToolNames(ctx.team)]))
              : undefined,
          contextMode: ctx.contextMode,
          executeTool: async (toolName, args, toolCtx) =>
            executeNativeTool(toolName, args, {
              sessionId: toolCtx.streamId,
              workspace: toolCtx.workspace,
              visionSupport: toolCtx.visionSupport,
              signal: toolCtx.signal,
              onVisionAttachment: toolCtx.onVisionAttachment,
              multiAgent: handlers,
            }),
        });
        const finalOutput =
          result.finalText.trim() ||
          (result.aborted ? 'Hand-off aborted before finishing.' : 'Completed with no final message.');
        await writeMemberOutputFile({
          runId,
          personaName: member.name,
          task: cleanTask,
          status: result.aborted ? 'aborted' : result.error ? 'error' : 'completed',
          output: finalOutput,
        });
        recordHandoffRun({
          runId,
          sessionId: ctx.sessionId,
          toolCallId: '',
          personaName: member.name,
          task: cleanTask,
          status: result.aborted ? 'aborted' : result.error ? 'error' : 'completed',
          finalOutput,
          outputFilePath,
        });
      } catch (err: any) {
        await writeMemberOutputFile({
          runId,
          personaName: member.name,
          task: cleanTask,
          status: 'error',
          output: `Error: ${err?.message || String(err)}`,
        }).catch(() => {});
      }
    });

    return {
      success: true,
      member: member.name,
      status: 'running',
      run_id: runId,
      output_file_path: outputFilePath,
      note: 'The member is working in the background. Use read_team_member_output with run_id to read the result.',
    };
  };

  const handOffToLeader: MultiAgentToolHandlers['handOffToLeader'] = async ({
    task,
    wait_for_output,
  }) => {
    const cleanTask = String(task || '').trim();
    if (!cleanTask) return { success: false, error: 'task is required.' };
    if (isLeader) {
      return {
        success: false,
        error: 'You are the team leader. Hand work to a member with hand_off_to_team_member.',
      };
    }

    emitHandoffEvent(ctx, currentPersona!.name, ctx.team.leader.name, cleanTask, 'to_leader');

    const wait = wait_for_output !== false;
    if (wait) {
      const output = await runLeaderTurn(ctx, cleanTask);
      return { success: true, leader: ctx.team.leader.name, status: 'completed', output };
    }

    const runId = newHandoffRunId();
    recordHandoffRun({
      runId,
      sessionId: ctx.sessionId,
      toolCallId: '',
      personaName: ctx.team.leader.name,
      task: cleanTask,
      status: 'running',
      finalOutput: '',
    });
    setImmediate(async () => {
      try {
        const output = await runLeaderTurn(ctx, cleanTask);
        recordHandoffRun({
          runId,
          sessionId: ctx.sessionId,
          toolCallId: '',
          personaName: ctx.team.leader.name,
          task: cleanTask,
          status: 'completed',
          finalOutput: output,
        });
      } catch (err: any) {
        recordHandoffRun({
          runId,
          sessionId: ctx.sessionId,
          toolCallId: '',
          personaName: ctx.team.leader.name,
          task: cleanTask,
          status: 'error',
          finalOutput: `Error: ${err?.message || String(err)}`,
        });
      }
    });
    return {
      success: true,
      leader: ctx.team.leader.name,
      status: 'running',
      run_id: runId,
      note: 'The leader is working in the background. Use read_team_member_output with run_id to read the result.',
    };
  };

  const listTeamMembers: MultiAgentToolHandlers['listTeamMembers'] = async () => ({
    success: true,
    team: ctx.team.name,
    leader: {
      name: ctx.team.leader.name,
      description: ctx.team.leader.description,
      is_leader: true,
    },
    members: ctx.team.members.map((m) => ({
      name: m.name,
      description: m.description,
      stream_id: memberStreamId(ctx.sessionId, m.id),
    })),
    count: ctx.team.members.length,
  });

  const readMemberOutput: MultiAgentToolHandlers['readMemberOutput'] = async ({ run_id }) => {
    const run = db.getSubAgentRun(String(run_id || ''));
    if (!run) return { success: false, error: `Hand-off run "${run_id}" not found.` };
    let fileContent = '';
    if (run.output_file_path) {
      try {
        const fs = await import('node:fs/promises');
        fileContent = await fs.readFile(run.output_file_path, 'utf-8');
      } catch {
        fileContent = '';
      }
    }
    return {
      success: true,
      run_id: run.id,
      persona: run.agent_name,
      status: run.status,
      final_output: run.final_output,
      output_file_path: run.output_file_path,
      output_file_content: fileContent,
    };
  };

  return { handOffToMember, handOffToLeader, listTeamMembers, readMemberOutput };
}

/**
 * Runs the team leader (`src/multi-agent/leader-agent.ts`).
 * The leader is a full Mythgram agent with all tools plus the team hand-off tools.
 */
export async function runLeaderTurn(ctx: TeamRunContext, userMessage: string): Promise<string> {
  const leader = ctx.team.leader;
  const streamId = ctx.sessionId;

  if (isMultiAgentStreamRunning(streamId)) {
    return 'The team leader is already working on a task. Please wait for it to finish.';
  }

  appendMultiAgentUserMessage(streamId, userMessage);

  const { loadMultiAgentBasePrompt } = await import('./prompt.js');
  const basePrompt = await loadMultiAgentBasePrompt(ctx.workspace);
  const systemPrompt = buildLeaderSystemPrompt({
    basePrompt,
    team: ctx.team,
    workspace: ctx.workspace,
  });

  const allowedTools =
    leader.tools.length > 0
      ? Array.from(new Set([...leader.tools, ...teamToolNames(ctx.team)]))
      : undefined;

  const handlers = await createMultiAgentToolHandlers(ctx, null);
  const { executeNativeTool } = await import('../tools/index.js');

  const result = await runMultiAgentTurn({
    streamId,
    sessionId: ctx.sessionId,
    teamId: ctx.team.id,
    teamName: ctx.team.name,
    personaName: leader.name,
    agentLabel: `Team Leader: ${leader.name}`,
    workspace: ctx.workspace,
    providerId: ctx.providerId,
    modelId: ctx.modelId,
    systemPrompt,
    allowedTools,
    contextMode: ctx.contextMode,
    signal: ctx.signal,
    controllerKey: ctx.sessionId,
    executeTool: async (toolName, args, toolCtx) =>
      executeNativeTool(toolName, args, {
        sessionId: toolCtx.streamId,
        workspace: toolCtx.workspace,
        visionSupport: toolCtx.visionSupport,
        signal: toolCtx.signal,
        onVisionAttachment: toolCtx.onVisionAttachment,
        multiAgent: handlers,
      }),
  });

  if (result.error) return `The team leader failed: ${result.error}`;
  return (
    result.finalText.trim() ||
    (result.aborted
      ? 'The team leader was stopped before finishing.'
      : 'The team leader finished with no final message.')
  );
}

export { generateMultiAgentId };