import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { resolveAgentRef } from '../events.js';
import { sendReport } from '../engine.js';
import { leaderAgentId } from '../index.js';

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
    const ma = context.multiAgent;
    if (!ma) {
      throw new Error('message_team_leader is only available inside a multi-agent team.');
    }
    if (ma.agentRole === 'leader') {
      throw new Error(
        'The team leader cannot call message_team_leader. Use delegate_task_or_send_message or send_message_to_team instead.'
      );
    }

    const from = resolveAgentRef(ma.teamId, ma.agentId);
    if (!from) throw new Error('Team member not found.');

    const content = `From ${args.my_name}: ${args.message}`;
    const res = sendReport(ma.teamId, ma.agentId, leaderAgentId(ma.teamId), 'report', content);

    return {
      success: res.delivered !== 'failed',
      delivered: res.delivered,
      reason: res.reason,
      message:
        res.delivered === 'queued'
          ? 'The team leader is currently working. Your report was queued and will be delivered to the leader together with any other pending reports as soon as it is free.'
          : res.delivered === 'failed'
          ? res.reason || 'Could not deliver the message to the team leader.'
          : 'Your report was delivered to the team leader.',
    };
  },
};