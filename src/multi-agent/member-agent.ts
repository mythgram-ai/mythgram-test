import { db } from '../db/index.js';
import type { AgentTeamMemberRow } from '../db/index.js';
import { deliverToMember, isAgentRunning } from './orchestrator.js';
import { abortTeamAgent, buildAgentSystemPrompt } from './engine.js';
import { emitAgentStatus } from './events.js';
import { setTeamAgentStatus } from './store.js';

/**
 * Member agent (`src/multi-agent/member-agent.ts`).
 *
 * A team member is also a first-class, fully-capable Mythgram agent with the complete
 * toolset plus the member-only multi-agent tools (`message_team_leader`,
 * `list_agent_team_members`, and optionally `send_message_to_team`). It is NOT a sub-agent.
 */

export function getTeamMembers(teamId: string): AgentTeamMemberRow[] {
  return db.listAgentTeamMembers(teamId).filter((m) => m.role === 'member');
}

export function getMember(teamId: string, memberId: string): AgentTeamMemberRow | null {
  const member = db.getAgentTeamMember(memberId);
  if (!member || member.team_id !== teamId || member.role !== 'member') return null;
  return member;
}

export function getMemberSystemPrompt(
  teamId: string,
  memberId: string,
  workspace: string
): string | null {
  const member = getMember(teamId, memberId);
  return member ? buildAgentSystemPrompt(member, workspace) : null;
}

export function isMemberRunning(teamId: string, memberId: string): boolean {
  const member = getMember(teamId, memberId);
  return member ? isAgentRunning(member.id) : false;
}

/** Dispatches a task/instruction from the leader to a member. */
export async function startMemberFromLeader(params: {
  teamId: string;
  leaderId: string;
  leaderName: string;
  memberId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}) {
  return deliverToMember({
    teamId: params.teamId,
    memberId: params.memberId,
    senderMemberId: params.leaderId,
    senderName: params.leaderName,
    message: params.message,
    workspace: params.workspace,
    signal: params.signal,
  });
}

/** Sends a direct message from a user to a specific member (member card input in the UI). */
export async function runMemberFromUser(params: {
  teamId: string;
  memberId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}) {
  return deliverToMember({
    teamId: params.teamId,
    memberId: params.memberId,
    message: params.message,
    senderMemberId: '',
    senderName: 'user',
    workspace: params.workspace,
    signal: params.signal,
  });
}

export function abortMemberRun(teamId: string, memberId: string): boolean {
  const member = getMember(teamId, memberId);
  if (!member) return false;
  const aborted = abortTeamAgent(memberId);
  setTeamAgentStatus(memberId, 'idle');
  emitAgentStatus(teamId, memberId, 'idle');
  return aborted;
}