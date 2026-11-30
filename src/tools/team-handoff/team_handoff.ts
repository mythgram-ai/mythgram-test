import { z } from 'zod';
import { MythgramTool } from '../types.js';

const WAIT_FOR_OUTPUT_DESCRIPTION =
  'When true (default) the hand-off runs synchronously and its final answer is returned to you. Set false to run it in the background and read the result later with read_team_member_output.';

export const handOffToTeamMemberSchema = z
  .object({
    member_name: z
      .string()
      .min(1)
      .describe('Name of the team member to hand the task off to (must exist in this team).'),
    task: z
      .string()
      .min(1)
      .describe(
        'The complete, self-contained task for the team member: goal, constraints, absolute file paths, and exactly what to return.'
      ),
    wait_for_output: z.boolean().optional().describe(WAIT_FOR_OUTPUT_DESCRIPTION),
  })
  .strict();

export const handOffToTeamMemberTool: MythgramTool<typeof handOffToTeamMemberSchema> = {
  name: 'hand_off_to_team_member',
  description:
    'Hand off work to another member of your multi-agent team. The member is a full Mythgram agent with every tool, its own persistent chat history, and the shared workspace.',
  schema: handOffToTeamMemberSchema,
  execute: async (args, context) => {
    if (!context.multiAgent) {
      throw new Error('hand_off_to_team_member is only available inside a multi-agent team.');
    }
    return context.multiAgent.handOffToMember(args);
  },
};

export const handOffToTeamLeaderSchema = z
  .object({
    task: z
      .string()
      .min(1)
      .describe('A complete message/task for the team leader, including all needed context.'),
    wait_for_output: z.boolean().optional().describe(WAIT_FOR_OUTPUT_DESCRIPTION),
  })
  .strict();

export const handOffToTeamLeaderTool: MythgramTool<typeof handOffToTeamLeaderSchema> = {
  name: 'hand_off_to_team_leader',
  description:
    'Hand off work or a report to the leader of your multi-agent team. Use it to escalate, ask for a decision, or report that your part is complete.',
  schema: handOffToTeamLeaderSchema,
  execute: async (args, context) => {
    if (!context.multiAgent) {
      throw new Error('hand_off_to_team_leader is only available inside a multi-agent team.');
    }
    return context.multiAgent.handOffToLeader(args);
  },
};

export const listTeamMembersSchema = z.object({}).strict();

export const listTeamMembersTool: MythgramTool<typeof listTeamMembersSchema> = {
  name: 'list_team_members',
  description:
    'List the leader and every member of the current multi-agent team, with their roles and descriptions.',
  schema: listTeamMembersSchema,
  execute: async (_args, context) => {
    if (!context.multiAgent) {
      throw new Error('list_team_members is only available inside a multi-agent team.');
    }
    return context.multiAgent.listTeamMembers();
  },
};

export const readTeamMemberOutputSchema = z
  .object({
    run_id: z
      .string()
      .min(1)
      .describe('The run_id returned by a background hand-off (wait_for_output: false).'),
  })
  .strict();

export const readTeamMemberOutputTool: MythgramTool<typeof readTeamMemberOutputSchema> = {
  name: 'read_team_member_output',
  description:
    'Read the status and final output file of a background multi-agent hand-off started earlier.',
  schema: readTeamMemberOutputSchema,
  execute: async (args, context) => {
    if (!context.multiAgent) {
      throw new Error('read_team_member_output is only available inside a multi-agent team.');
    }
    return context.multiAgent.readMemberOutput(args);
  },
};

export const MULTI_AGENT_TEAM_TOOLS: MythgramTool<any>[] = [
  handOffToTeamMemberTool,
  handOffToTeamLeaderTool,
  listTeamMembersTool,
  readTeamMemberOutputTool,
];

export const MULTI_AGENT_TEAM_TOOL_NAMES = new Set(
  MULTI_AGENT_TEAM_TOOLS.map((t) => t.name)
);