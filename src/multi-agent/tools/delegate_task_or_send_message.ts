import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import {
  findMemberByExactId,
  listTeamRowMembers,
  type MultiAgentToolContext,
} from './shared.js';
import { startMemberFromLeader } from '../orchestrator.js';

const delegateMessageSchema = z
  .object({
    agent_id: z
      .string()
      .min(1)
      .describe('The exact ID of the team member agent that should receive this message.'),
    message: z
      .string()
      .min(1)
      .describe(
        'The message to send to the team member. For task assignments, include all necessary context, requirements, constraints, and expected results so the team member can work independently. Can also be a question, instruction, update, feedback, or clarification.'
      ),
  })
  .strict();

export const delegateTaskOrSendMessageSchema = z
  .object({
    messages: z
      .array(delegateMessageSchema)
      .min(1)
      .describe(
        'A list of messages to send to team members. Each message can contain a task, instruction, question, update, feedback, clarification request, or general communication.'
      ),
  })
  .strict();

export const delegateTaskOrSendMessageTool: MythgramTool<
  typeof delegateTaskOrSendMessageSchema
> = {
  name: 'delegate_task_or_send_message',
  description:
    'Delegate tasks or communicate with one or more team members in your multi-agent team. Use this tool whenever you need to send a task, instruction, question, update, feedback, additional context, clarification, or general message to a team member. You can communicate with multiple team members in a single call. For task delegation, provide a clear, complete, and self-contained message containing the objective, relevant context, requirements, constraints, and expected result. Select the most appropriate team member based on their specialization and capabilities. Independent tasks can be assigned to multiple team members simultaneously for parallel execution. Do not assign dependent tasks simultaneously unless the required dependencies or results are already available. This tool can also be used for normal agent-to-agent communication, such as asking questions, requesting clarification, sharing information, providing feedback, sending updates, or continuing a conversation. Always use the exact agent ID of the intended team member. Each team member receives the provided message and can respond with the requested information or the result of the assigned task.',
  schema: delegateTaskOrSendMessageSchema,
  execute: async (args, context) => {
    const ctx = context as typeof context & { multiAgent?: MultiAgentToolContext };
    const multi = ctx.multiAgent;
    if (!multi || multi.role !== 'leader') {
      throw new Error('delegate_task_or_send_message is only available to the team leader.');
    }

    const members = listTeamRowMembers(multi.teamId).filter((m) => m.role === 'member');
    const results: any[] = [];

    for (const entry of args.messages) {
      const target = findMemberByExactId(multi.teamId, entry.agent_id);
      if (!target || target.role !== 'member') {
        results.push({
          agent_id: entry.agent_id,
          ok: false,
          error: `No team member with agent_id "${entry.agent_id}". Use list_agent_team_members to get exact agent IDs.`,
        });
        continue;
      }

      try {
        const run = await startMemberFromLeader({
          teamId: multi.teamId,
          leaderId: multi.agentId,
          leaderName: multi.agentName,
          memberId: target.id,
          message: entry.message,
          workspace: context.workspace,
          signal: context.signal,
        });
        results.push({
          agent_id: target.id,
          name: target.name,
          ok: true,
          status: 'dispatched',
          note: run.running
            ? 'The member is working on this and will report back when finished.'
            : 'The member finished and its reply is included.',
          reply: run.reply,
        });
      } catch (err: any) {
        results.push({
          agent_id: target.id,
          name: target.name,
          ok: false,
          error: err?.message || String(err),
        });
      }
    }

    return {
      success: results.some((r) => r.ok),
      dispatched: results.filter((r) => r.ok).length,
      available_member_ids: members.map((m) => m.id),
      results,
    };
  },
};