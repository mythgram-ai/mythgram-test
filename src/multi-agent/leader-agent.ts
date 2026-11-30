import { db } from '../db/index.js';
import type { AgentTeamMemberRow } from '../db/index.js';
import {
  startLeaderFromUser,
  deliverToLeader,
  getActiveRun,
  isAgentRunning,
} from './orchestrator.js';
import { multiAgentEvents, emitAgentStatus } from './events.js';
import { abortTeamAgent } from './engine.js';
import { setTeamAgentStatus } from './store.js';
import { buildAgentSystemPrompt } from './engine.js';

/**
 * Leader agent (`src/multi-agent/leader-agent.ts`).
 *
 * The leader is a first-class, fully-capable Mythgram agent with the complete toolset plus
 * the leader-only multi-agent tools (`delegate_task_or_send_message`,
 * `get_team_members_status`, `list_agent_team_members`, and optionally `send_message_to_team`).
 * It is NOT a sub-agent. Runtime execution lives in the shared engine; this module exposes
 * the leader-specific lifecycle used by the HTTP API and the member auto-report path.
 */

export function getLeaderForTeam(teamId: string): AgentTeamMemberRow | null {
  return db.listAgentTeamMembers(teamId).find((m) => m.role === 'leader') || null;
}

export function getLeaderSystemPrompt(teamId: string, workspace: string): string | null {
  const leader = getLeaderForTeam(teamId);
  return leader ? buildAgentSystemPrompt(leader, workspace) : null;
}

export function isLeaderRunning(teamId: string): boolean {
  const leader = getLeaderForTeam(teamId);
  return leader ? isAgentRunning(leader.id) : false;
}

/** Starts a leader turn from a user message typed in the main team chat. */
export async function runLeaderFromUser(params: {
  teamId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<{ running: boolean; reply?: string }> {
  const leader = getLeaderForTeam(params.teamId);
  if (!leader) {
    throw new Error('This team has no leader yet. Add a leader before chatting.');
  }
  return startLeaderFromUser({
    teamId: params.teamId,
    leaderId: leader.id,
    message: params.message,
    workspace: params.workspace,
    signal: params.signal,
  });
}

/** Delivers a member's report (or any message) to the team leader. */
export async function sendMessageToLeader(params: {
  teamId: string;
  senderMemberId: string;
  senderName: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}) {
  const leader = getLeaderForTeam(params.teamId);
  if (!leader) throw new Error('This team has no leader.');
  return deliverToLeader({
    teamId: params.teamId,
    leaderId: leader.id,
    senderMemberId: params.senderMemberId,
    senderName: params.senderName,
    message: params.message,
    workspace: params.workspace,
    signal: params.signal,
  });
}

export function abortLeaderRun(teamId: string): boolean {
  const leader = getLeaderForTeam(teamId);
  if (!leader) return false;
  const aborted = abortTeamAgent(leader.id);
  setTeamAgentStatus(leader.id, 'idle');
  emitAgentStatus(teamId, leader.id, 'idle');
  return aborted;
}

export function getLeaderActiveRun(teamId: string) {
  const leader = getLeaderForTeam(teamId);
  return leader ? getActiveRun(leader.id) : undefined;
}

export { multiAgentEvents };