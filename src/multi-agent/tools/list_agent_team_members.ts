import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { buildRoster, describeRoster, type MultiAgentToolContext } from './shared.js';

export const listAgentTeamMembersSchema = z.object({}).strict();

/**
 * Available to BOTH leaders and members. Returns the team roster (id, role, description,
 * status) and never exposes any agent's system prompt.
 */
export const listAgentTeamMembersTool: MythgramTool<typeof listAgentTeamMembersSchema> = {
  name: 'list_agent_team_members',
  description: 'Get a list of all agent team members available to the current agent.',
  schema: listAgentTeamMembersSchema,
  execute: async (_args, context) => {
    const ctx = context as typeof context & { multiAgent?: MultiAgentToolContext };
    const multi = ctx.multiAgent;
    if (!multi) {
      throw new Error('list_agent_team_members is only available inside a multi-agent team.');
    }
    const roster = buildRoster(multi.teamId);
    return {
      success: true,
      your_agent_id: multi.agentId,
      your_role: multi.role,
      members: roster,
      roster_summary: describeRoster(roster),
    };
  },
};