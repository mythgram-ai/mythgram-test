import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import {
  buildRoster,
  findMemberByExactId,
  normalizeStatus,
  type MultiAgentToolContext,
} from './shared.js';
import { getPendingMessages, markMessagesDelivered } from '../queue.js';
import { isAgentRunning } from '../orchestrator.js';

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
    const ctx = context as typeof context & { multiAgent?: MultiAgentToolContext };
    const multi = ctx.multiAgent;
    if (!multi || multi.role !== 'leader') {
      throw new Error('get_team_members_status is only available to the team leader.');
    }

    const roster = buildRoster(multi.teamId);
    const rosterMap = new Map(roster.map((r) => [r.agent_id, r]));
    const statuses: any[] = [];

    for (const agentId of args.agent_ids) {
      const member = findMemberByExactId(multi.teamId, agentId);
      if (!member) {
        statuses.push({
          agent_id: agentId,
          found: false,
          error: 'No agent with this ID in your team.',
        });
        continue;
      }
      const base = rosterMap.get(agentId);
      const live = isAgentRunning(agentId);
      const status = live ? 'working' : normalizeStatus(member.status);
      statuses.push({
        agent_id: agentId,
        found: true,
        name: member.name,
        role: member.role,
        description: member.description,
        status,
        live,
      });
    }

    // Per spec: when the leader checks status while working, deliver any reports queued
    // in the meantime together with the tool result (single batch, nothing lost).
    const pending = getPendingMessages(multi.teamId, multi.agentId);
    let queuedReports: any[] | undefined;
    if (pending.length > 0) {
      queuedReports = pending;
      markMessagesDelivered(pending.map((p) => p.id));
    }

    return {
      success: true,
      statuses,
      queued_report_count: pending.length,
      queued_reports: queuedReports,
      note:
        pending.length > 0
          ? `${pending.length} member report(s) arrived while you were working and are included in queued_reports.`
          : undefined,
    };
  },
};