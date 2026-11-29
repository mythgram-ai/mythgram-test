import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { buildTeamRoster } from '../index.js';

export const listAgentTeamMembersSchema = z.object({}).strict();

export const listAgentTeamMembersTool: MythgramTool<typeof listAgentTeamMembersSchema> = {
  name: 'list_agent_team_members',
  description: 'Get a list of all agent team members available to the current agent.',
  schema: listAgentTeamMembersSchema,
  execute: async (_args, context) => {
    const ma = context.multiAgent;
    if (!ma) {
      throw new Error(
        'list_agent_team_members is only available inside a multi-agent team.'
      );
    }
    const roster = buildTeamRoster(ma.teamId);
    if (!roster.team) {
      throw new Error('Team not found.');
    }
    // System prompts are intentionally never exposed here.
    return {
      success: true,
      team_id: roster.team.id,
      team_name: roster.team.name,
      caller: {
        agent_id: ma.agentId,
        role: ma.agentRole,
      },
      leader: roster.leader,
      members: roster.members,
      count: (roster.leader ? 1 : 0) + roster.members.length,
    };
  },
};