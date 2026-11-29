import { delegateTaskOrSendMessageTool } from './delegate_task_or_send_message.js';
import { getTeamMembersStatusTool } from './get_team_members_status.js';
import { listAgentTeamMembersTool } from './list_agent_team_members.js';
import { messageTeamLeaderTool } from './message_team_leader.js';
import { sendMessageToTeamTool } from './send_message_to_team.js';
import { getMultiAgentSettings } from '../index.js';
import type { MythgramTool } from '../../tools/types.js';

export { delegateTaskOrSendMessageTool } from './delegate_task_or_send_message.js';
export { getTeamMembersStatusTool } from './get_team_members_status.js';
export { listAgentTeamMembersTool } from './list_agent_team_members.js';
export { messageTeamLeaderTool } from './message_team_leader.js';
export { sendMessageToTeamTool } from './send_message_to_team.js';

export const DELEGATE_TOOL = 'delegate_task_or_send_message';
export const STATUS_TOOL = 'get_team_members_status';
export const LIST_TOOL = 'list_agent_team_members';
export const MESSAGE_LEADER_TOOL = 'message_team_leader';
export const SEND_TEAM_TOOL = 'send_message_to_team';

/** Tools that only the team leader may call. */
export const LEADER_ONLY_TOOL_NAMES = [DELEGATE_TOOL, STATUS_TOOL];

/** Tools only a team member may call. */
export const MEMBER_ONLY_TOOL_NAMES = [MESSAGE_LEADER_TOOL];

/** Tools available to any team agent (leader and member). */
export const SHARED_TEAM_TOOL_NAMES = [LIST_TOOL, SEND_TEAM_TOOL];

export const ALL_MULTI_AGENT_TOOLS: MythgramTool<any>[] = [
  delegateTaskOrSendMessageTool,
  getTeamMembersStatusTool,
  listAgentTeamMembersTool,
  messageTeamLeaderTool,
  sendMessageToTeamTool,
];

export const MULTI_AGENT_TOOL_NAME_SET = new Set<string>(
  ALL_MULTI_AGENT_TOOLS.map((t) => t.name)
);

export function isMultiAgentToolName(name: string): boolean {
  return MULTI_AGENT_TOOL_NAME_SET.has(name);
}

/**
 * Builds the leader toolset: every existing native tool the user has (`baseNames`),
 * plus the leader-only team tools. `send_message_to_team` is included only when
 * agent-to-agent messaging is enabled in Settings.
 */
export function getLeaderToolNames(baseNames: string[]): string[] {
  // `baseNames` comes from the full native registry (which already includes the
  // multi-agent tools). Strip every team tool first, then add only what this role may use.
  const base = baseNames.filter((n) => !MULTI_AGENT_TOOL_NAME_SET.has(n));
  const names = new Set<string>([...base, ...LEADER_ONLY_TOOL_NAMES, LIST_TOOL]);
  if (getMultiAgentSettings().agentToAgent) names.add(SEND_TEAM_TOOL);
  return [...names];
}

/**
 * Builds the member toolset: every existing native tool the user has, plus
 * `message_team_leader` and `list_agent_team_members`. `send_message_to_team`
 * only when agent-to-agent messaging is enabled.
 */
export function getMemberToolNames(baseNames: string[]): string[] {
  const base = baseNames.filter((n) => !MULTI_AGENT_TOOL_NAME_SET.has(n));
  const names = new Set<string>([...base, MESSAGE_LEADER_TOOL, LIST_TOOL]);
  if (getMultiAgentSettings().agentToAgent) names.add(SEND_TEAM_TOOL);
  return [...names];
}