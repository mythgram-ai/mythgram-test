import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import {
  findMemberByExactId,
  listTeamRowMembers,
  type MultiAgentToolContext,
} from './shared.js';
import { enqueueMessage } from '../queue.js';
import { isAgentToAgentEnabledForTeam } from '../store.js';
import { deliverToMember, deliverToLeader, isAgentRunning } from '../orchestrator.js';

const recipientSchema = z
  .object({
    agent_id: z
      .string()
      .min(1)
      .describe('The exact unique ID of the target agent team member.'),
    message: z
      .string()
      .min(1)
      .describe(
        'The message to send to this agent. It may contain a new task, instruction, question, request for clarification, feedback, context, update, follow-up, coordination request, or any other agent-to-agent communication.'
      ),
  })
  .strict();

export const sendMessageToTeamSchema = z
  .object({
    recipients: z
      .array(recipientSchema)
      .min(1)
      .describe(
        'The list of agent team members that should receive messages. Each recipient is identified by its exact agent ID and can receive an independent message.'
      ),
  })
  .strict();

export const sendMessageToTeamTool: MythgramTool<typeof sendMessageToTeamSchema> = {
  name: 'send_message_to_team',
  description:
    'Send messages to one or more agent team members using their exact agent IDs. Use this tool when you need to communicate with existing team members. Messages can be used to assign new tasks, provide instructions, ask questions, request clarification, share information or context, give feedback, send updates, continue an existing discussion, coordinate work, delegate responsibilities, change priorities, request progress reports, or have general agent-to-agent communication. Multiple team members can receive messages in a single tool call.',
  schema: sendMessageToTeamSchema,
  execute: async (args, context) => {
    const ctx = context as typeof context & { multiAgent?: MultiAgentToolContext };
    const multi = ctx.multiAgent;
    if (!multi) {
      throw new Error('send_message_to_team is only available inside a multi-agent team.');
    }
    if (!isAgentToAgentEnabledForTeam(multi.teamId)) {
      throw new Error(
        'Agent-to-agent communication is disabled for this team. It must be enabled in Settings → Multi-Agent (Agent-to-Agent Communication) and enabled on this team.'
      );
    }

    const results: any[] = [];
    for (const recipient of args.recipients) {
      const target = findMemberByExactId(multi.teamId, recipient.agent_id);
      if (!target || target.id === multi.agentId) {
        results.push({
          agent_id: recipient.agent_id,
          ok: false,
          error:
            target && target.id === multi.agentId
              ? 'You cannot send a message to yourself.'
              : `No team agent with agent_id "${recipient.agent_id}". Use list_agent_team_members for exact IDs.`,
        });
        continue;
      }

      // Busy recipient → queue so the sender is never blocked.
      if (isAgentRunning(target.id)) {
        const queued = enqueueMessage({
          teamId: multi.teamId,
          senderMemberId: multi.agentId,
          senderName: multi.agentName,
          recipientMemberId: target.id,
          message: recipient.message,
        });
        results.push({
          agent_id: target.id,
          name: target.name,
          ok: true,
          queued: true,
          queue_id: queued.id,
        });
        continue;
      }

      try {
        const isLeaderTarget = target.role === 'leader';
        const delivery = isLeaderTarget
          ? await deliverToLeader({
              teamId: multi.teamId,
              leaderId: target.id,
              senderMemberId: multi.agentId,
              senderName: multi.agentName,
              message: recipient.message,
              workspace: context.workspace,
              signal: context.signal,
            })
          : await deliverToMember({
              teamId: multi.teamId,
              memberId: target.id,
              senderMemberId: multi.agentId,
              senderName: multi.agentName,
              message: recipient.message,
              workspace: context.workspace,
              signal: context.signal,
            });
        results.push({
          agent_id: target.id,
          name: target.name,
          ok: true,
          queued: false,
          reply: delivery.reply,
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
      delivered_count: results.filter((r) => r.ok).length,
      recipients: listTeamRowMembers(multi.teamId).map((m) => ({
        agent_id: m.id,
        name: m.name,
        role: m.role,
      })),
      results,
    };
  },
};