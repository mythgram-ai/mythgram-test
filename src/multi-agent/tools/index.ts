import { z } from 'zod';
import { toOpenAIToolDefinition } from '../../tools/types.js';
import type { MythgramTool, ToolContext } from '../../tools/types.js';
import type { MultiAgentToolContext, TeamToolRole } from './shared.js';
import { isAgentToAgentEnabledForTeam } from '../store.js';

import { delegateTaskOrSendMessageTool } from './delegate_task_or_send_message.js';
import { getTeamMembersStatusTool } from './get_team_members_status.js';
import { listAgentTeamMembersTool } from './list_agent_team_members.js';
import { messageTeamLeaderTool } from './message_team_leader.js';
import { sendMessageToTeamTool } from './send_message_to_team.js';

export * from './shared.js';
export { delegateTaskOrSendMessageTool } from './delegate_task_or_send_message.js';
export { getTeamMembersStatusTool } from './get_team_members_status.js';
export { listAgentTeamMembersTool } from './list_agent_team_members.js';
export { messageTeamLeaderTool } from './message_team_leader.js';
export { sendMessageToTeamTool } from './send_message_to_team.js';

/**
 * Native multi-agent tool registry (`src/multi-agent/tools`).
 *
 * These are real native function-calling tools (zod schemas → OpenAI `tools`), layered on
 * top of the agent's existing toolbox. They are only registered in multi-agent mode and
 * are scoped per role.
 */

const LEADER_TOOL_NAMES = [
  'delegate_task_or_send_message',
  'get_team_members_status',
  'list_agent_team_members',
] as const;

const MEMBER_TOOL_NAMES = ['message_team_leader', 'list_agent_team_members'] as const;

const SEND_MESSAGE_TO_TEAM_NAME = 'send_message_to_team';

const ALL_MULTI_AGENT_TOOLS: MythgramTool<any>[] = [
  delegateTaskOrSendMessageTool,
  getTeamMembersStatusTool,
  listAgentTeamMembersTool,
  messageTeamLeaderTool,
  sendMessageToTeamTool,
];

export const MULTI_AGENT_TOOLS_MAP = new Map<string, MythgramTool<any>>(
  ALL_MULTI_AGENT_TOOLS.map((t) => [t.name, t])
);

/** Tool names available to a role, before the agent-to-agent gate is applied. */
export function getMultiAgentToolNames(
  role: TeamToolRole,
  teamId: string,
  agentToAgentTeamOptIn: boolean
): string[] {
  const base: string[] =
    role === 'leader' ? [...LEADER_TOOL_NAMES] : [...MEMBER_TOOL_NAMES];
  if (agentToAgentTeamOptIn && isAgentToAgentEnabledForTeam(teamId)) {
    base.push(SEND_MESSAGE_TO_TEAM_NAME);
  }
  return base;
}

/** OpenAI native tool definitions to append to the agent's `tools` parameter. */
export function getMultiAgentToolDefinitions(
  role: TeamToolRole,
  teamId: string,
  agentToAgentTeamOptIn: boolean
) {
  const names = new Set(getMultiAgentToolNames(role, teamId, agentToAgentTeamOptIn));
  return ALL_MULTI_AGENT_TOOLS.filter((t) => names.has(t.name)).map((t) =>
    toOpenAIToolDefinition(t)
  );
}

export function isMultiAgentToolName(name: string): boolean {
  return MULTI_AGENT_TOOLS_MAP.has(name);
}

/**
 * Executes a multi-agent native tool. The multi-agent context (teamId/agentId/role) is
 * attached to the base `ToolContext` so the tool knows which team and agent it belongs to.
 */
export async function executeMultiAgentTool(
  toolName: string,
  rawArgs: any,
  context: ToolContext,
  multiAgent: MultiAgentToolContext
): Promise<any> {
  const tool = MULTI_AGENT_TOOLS_MAP.get(toolName);
  if (!tool) {
    throw new Error(`Unknown multi-agent tool: ${toolName}`);
  }
  const parsed = tool.schema.parse(rawArgs);
  const enriched = context as ToolContext & { multiAgent: MultiAgentToolContext };
  enriched.multiAgent = multiAgent;
  return await tool.execute(parsed, enriched);
}

// Re-export zod so consumers can build custom schemas without importing zod twice.
export { z };