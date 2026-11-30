import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { listTeamRowMembers, type MultiAgentToolContext } from './shared.js';
import { enqueueMessage } from '../queue.js';
import { deliverToLeader, isAgentRunning } from '../orchestrator.js';

export const messageTeamLeaderSchema = z
  .object({
    my_name: z
      .string()
      .min(1)
      .describe(
        'Your name as the team member sending this message. This identifies who is communicating with the head team leader.'
      ),
    message: z
      .string()
      .min(1)
      .describe(
        'The message to send to the head team leader. This can be a task completion report, progress update, question, request for clarification, important information, or general work-related communication.'
      ),
  })
  .strict();

export const messageTeamLeaderTool: MythgramTool<typeof messageTeamLeaderSchema> = {
  name: 'message_team_leader',
  description:
    'Use this tool to communicate directly with the head team leader. You can use it to inform the team leader that a task has been completed, report task progress or updates, ask questions, request clarification or guidance, share important information, or have general work-related communication. Always provide your name so the head team leader knows which team member sent the message.',
  schema: messageTeamLeaderSchema,
  execute: async (args, context) => {
    const ctx = context as typeof context & { multiAgent?: MultiAgentToolContext };
    const multi = ctx.multiAgent;
    if (!multi || multi.role !== 'member') {
      throw new Error('message_team_leader is only available to team members.');
    }

    const leader = listTeamRowMembers(multi.teamId).find((m) => m.role === 'leader');
    if (!leader) {
      throw new Error('This team has no leader to message.');
    }

    const senderName = args.my_name.trim() || multi.agentName;

    // If the leader is busy, queue the report and return immediately so this member can
    // keep working. The leader receives every queued report in one batch once it is idle.
    if (isAgentRunning(leader.id)) {
      const queued = enqueueMessage({
        teamId: multi.teamId,
        senderMemberId: multi.agentId,
        senderName,
        recipientMemberId: leader.id,
        message: args.message,
      });
      return {
        success: true,
        delivered: false,
        queued: true,
        queue_id: queued.id,
        message:
          'The team leader is currently working. Your report has been queued and will be delivered to the leader in a single batch as soon as the leader finishes its current work. You can continue with other work now.',
      };
    }

    // Leader is idle — wake it up with this report right away.
    const delivery = await deliverToLeader({
      teamId: multi.teamId,
      leaderId: leader.id,
      senderMemberId: multi.agentId,
      senderName,
      message: args.message,
      workspace: context.workspace,
      signal: context.signal,
    });

    return {
      success: true,
      delivered: true,
      queued: false,
      leader_status: delivery.running ? 'working' : 'idle',
      message:
        'Your report was delivered to the team leader. If the leader produced a reply, it is included below.',
      reply: delivery.reply,
    };
  },
};