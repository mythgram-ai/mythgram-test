import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { consumeQueuedInputForStatusCheck, getAgentStatus } from '../engine.js';

export const getTeamMembersStatusSchema = z
  .object({
    agent_ids: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        'A list of exact agent IDs whose current status should be retrieved. Multiple agents can be checked in a single call.'
      ),
  })
  .strict();

export const getTeamMembersStatusTool: MythgramTool<typeof getTeamMembersStatusSchema> = {
  name: 'get_team_members_status',
  description:
    'Get the current status of one or more agent team members. Use this tool when you need to check whether specific agents are currently working, idle, waiting, completed, failed, or otherwise unavailable. Provide the exact agent IDs of the agents whose status you want to check. You can check multiple agents in a single call. Use the returned status to monitor delegated tasks, determine whether an agent is available for new work, identify completed work, or detect agents that require attention.',
  schema: getTeamMembersStatusSchema,
  execute: async (args, context) => {
    const ma = context.multiAgent;
    if (!ma) {
      throw new Error(
        'get_team_members_status is only available inside a multi-agent team.'
      );
    }
    if (ma.agentRole !== 'leader') {
      throw new Error('Only the team leader can check team member status.');
    }

    const statuses = args.agent_ids.map((id) => getAgentStatus(ma.teamId, id));

    // Reports that piled up while the leader was working are handed over with this result and
    // removed from the queue, so the leader sees them immediately in one batch.
    const queued = consumeQueuedInputForStatusCheck(ma.teamId, ma.agentId);

    return {
      success: true,
      team_id: ma.teamId,
      count: statuses.length,
      statuses,
      queued_reports: {
        count: queued.items.length,
        received: queued.items.length > 0,
        content: queued.block,
        note:
          queued.items.length > 0
            ? `You just received ${queued.items.length} queued message(s). They are included in this result and were removed from your inbox. Act on all of them now.`
            : 'No reports were queued while you were working.',
      },
    };
  },
};