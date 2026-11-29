import { db } from '../db/index.js';
import {
  abortAgentRun,
  getAgentStatus,
  isAgentRunning,
  sendReport,
  startAgentRun,
} from './engine.js';
import { resolveAgentRef, type AgentRef } from './events.js';
import { leaderAgentId } from './index.js';

/**
 * Team Member runtime.
 *
 * A member is a persistent, first-class Mythgram agent (not a sub-agent): it has every
 * existing native tool plus `message_team_leader` (and `list_agent_team_members`, plus
 * `send_message_to_team` when agent-to-agent messaging is enabled). This module is the
 * member-facing facade over the shared multi-agent engine.
 */
export function getMemberRef(teamId: string, memberId: string): AgentRef | null {
  const ref = resolveAgentRef(teamId, memberId);
  return ref && ref.role === 'member' ? ref : null;
}

export function listMemberRefs(teamId: string): AgentRef[] {
  return db
    .listMultiAgentMembers(teamId)
    .map((m) => ({ agentId: m.id, name: m.name, role: 'member' as const }));
}

/** Starts (or joins) a member's run loop. Normally members run because they were delegated a task. */
export function runMemberAgent(params: {
  teamId: string;
  memberId: string;
  trigger?: 'user' | 'task' | 'message';
}): void {
  const member = getMemberRef(params.teamId, params.memberId);
  if (!member) return;
  startAgentRun({
    teamId: params.teamId,
    agent: member,
    trigger: params.trigger || 'task',
  });
}

export function isMemberAgentRunning(teamId: string, memberId: string): boolean {
  return isAgentRunning(teamId, memberId);
}

export function abortMemberAgent(teamId: string, memberId: string): boolean {
  return abortAgentRun(teamId, memberId);
}

export function memberStatus(teamId: string, memberId: string) {
  return getAgentStatus(teamId, memberId);
}

/** A member reports completion/progress to the leader (queued automatically when the leader is busy). */
export function memberReportToLeader(
  teamId: string,
  memberId: string,
  message: string,
  kind: 'report' | 'message' | 'peer' = 'report'
) {
  const member = getMemberRef(teamId, memberId);
  if (!member) return { delivered: 'failed' as const, reason: 'Team member not found.' };
  return sendReport(teamId, memberId, leaderAgentId(teamId), kind, message);
}