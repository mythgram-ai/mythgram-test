import { db } from '../db/index.js';
import { leaderAgentId } from './index.js';
import {
  abortAgentRun,
  abortTeamRuns,
  delegate,
  getAgentStatus,
  isAgentRunning,
  isLeaderRunning,
  startAgentRun,
} from './engine.js';
import { resolveAgentRef, type AgentRef } from './events.js';

/**
 * Team Leader runtime.
 *
 * The leader is a persistent, first-class Mythgram agent (not a sub-agent): it has every
 * existing native tool plus the leader-only team tools. This module is the leader-facing
 * facade over the shared multi-agent engine.
 */
export interface LeaderRunParams {
  teamId: string;
  trigger?: 'user' | 'task' | 'message';
}

export function getLeaderRef(teamId: string): AgentRef | null {
  return resolveAgentRef(teamId, leaderAgentId(teamId));
}

/** Starts (or joins) the leader's run loop in the background. */
export function runLeaderAgent(params: LeaderRunParams): void {
  const leader = getLeaderRef(params.teamId);
  if (!leader) return;
  startAgentRun({
    teamId: params.teamId,
    agent: leader,
    trigger: params.trigger || 'user',
  });
}

export function isLeaderAgentRunning(teamId: string): boolean {
  return isLeaderRunning(teamId);
}

export function abortLeaderAgent(teamId: string): boolean {
  return abortAgentRun(teamId, leaderAgentId(teamId));
}

/** Leader delegation with queueing when a member is busy. */
export function delegateFromLeader(
  teamId: string,
  messages: { agentId: string; message: string }[]
) {
  return delegate(teamId, leaderAgentId(teamId), messages);
}

export function leaderStatus(teamId: string) {
  return getAgentStatus(teamId, leaderAgentId(teamId));
}

/** Aborts every agent (leader + members) belonging to a team. */
export function abortAllTeamAgents(teamId: string): void {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return;
  abortTeamRuns(teamId);
}

export { isAgentRunning };