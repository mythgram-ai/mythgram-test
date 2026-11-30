import { db } from '../db/index.js';
import type { AgentTeamMemberRow } from '../db/index.js';
import { runAgentTurn } from './engine.js';
import { emitAgentStatus } from './events.js';
import {
  markAgentActuallyRunning,
  markAgentActuallyStopped,
  isAgentActuallyRunning,
} from './runtime-state.js';
import { drainAsBatch, enqueueMessage } from './queue.js';
import { setTeamAgentStatus } from './store.js';
import type { TeamAgentStatus } from './types.js';

/**
 * Central orchestrator (`src/multi-agent/orchestrator.ts`).
 *
 * Owns the multi-agent run lifecycle shared by `leader-agent.ts` and `member-agent.ts`:
 *  - claims an agent as "running" so incoming reports queue while it works,
 *  - runs the agent's ReAct turn (`engine.runAgentTurn`),
 *  - and when a LEADER becomes idle, flushes every queued member report to it in ONE batch,
 *    continuing the leader's work in a follow-up turn.
 *
 * Keeping this in one module avoids a circular import between the leader and member modules.
 */

/** In-flight turn promises, keyed by agent id. */
const activeRuns = new Map<string, Promise<{ running: boolean; reply?: string }>>();

export function getActiveRun(agentId: string) {
  return activeRuns.get(agentId);
}

export function isAgentRunning(agentId: string): boolean {
  return activeRuns.has(agentId) || isAgentActuallyRunning(agentId);
}

/** Returns the ids of every agent in a team that currently has a turn in flight. */
export function getRunningAgentIdsForTeam(teamId: string): string[] {
  const ids: string[] = [];
  for (const id of activeRuns.keys()) {
    const member = db.getAgentTeamMember(id);
    if (member && member.team_id === teamId) ids.push(id);
  }
  return ids;
}

function setStatus(agentId: string, teamId: string, status: TeamAgentStatus) {
  setTeamAgentStatus(agentId, status);
  emitAgentStatus(teamId, agentId, status);
}

function requireMember(teamId: string, agentId: string): AgentTeamMemberRow {
  const member = db.getAgentTeamMember(agentId);
  if (!member || member.team_id !== teamId) {
    throw new Error(`Agent "${agentId}" is not part of this team.`);
  }
  return member;
}

function resolveWorkspace(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  return db.getSetting('default_workspace', process.cwd()) || process.cwd();
}

export interface DeliveryResult {
  running: boolean;
  reply?: string;
}

// ==================== Member turns ====================

async function runMemberExclusive(params: {
  teamId: string;
  member: AgentTeamMemberRow;
  seedPrompt?: string;
  queuedText?: string;
  workspace: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  markAgentActuallyRunning(params.member.id, params.teamId);
  setStatus(params.member.id, params.teamId, 'working');

  const run = (async (): Promise<DeliveryResult> => {
    try {
      const result = await runAgentTurn({
        teamId: params.teamId,
        member: params.member,
        role: 'member',
        seedPrompt: params.seedPrompt,
        queuedReportsText: params.queuedText,
        workspace: params.workspace,
        signal: params.signal,
      });

      setStatus(
        params.member.id,
        params.teamId,
        result.status === 'error' ? 'failed' : 'idle'
      );

      // Auto-report to the leader if the member did not message the leader itself.
      if (
        result.finalOutput.trim() &&
        !result.toolsUsed.includes('message_team_leader') &&
        !result.toolsUsed.includes('send_message_to_team')
      ) {
        await reportMemberToLeader(params.teamId, params.member, result.finalOutput);
      }

      // Drain anything addressed to this member while it was busy.
      const drained = drainAsBatch(params.teamId, params.member.id);
      if (drained) {
        // Run once more with the batched incoming messages.
        return await runMemberExclusive({
          teamId: params.teamId,
          member: params.member,
          queuedText: drained.text,
          workspace: params.workspace,
          signal: params.signal,
        });
      }

      return { running: false, reply: result.finalOutput };
    } catch (err: any) {
      setStatus(params.member.id, params.teamId, 'failed');
      throw err;
    } finally {
      markAgentActuallyStopped(params.member.id);
      activeRuns.delete(params.member.id);
    }
  })();

  activeRuns.set(params.member.id, run);
  return run;
}

/** Delivers a message to a member: runs it now if idle, otherwise queues for later. */
export async function deliverToMember(params: {
  teamId: string;
  memberId: string;
  message: string;
  senderMemberId?: string;
  senderName?: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  const member = requireMember(params.teamId, params.memberId);

  if (isAgentRunning(member.id)) {
    enqueueMessage({
      teamId: params.teamId,
      senderMemberId: params.senderMemberId || '',
      senderName: params.senderName || 'team',
      recipientMemberId: member.id,
      message: params.message,
    });
    return { running: true };
  }

  return runMemberExclusive({
    teamId: params.teamId,
    member,
    seedPrompt: params.message,
    workspace: resolveWorkspace(params.workspace),
    signal: params.signal,
  });
}

// ==================== Leader turns ====================

/**
 * Reports a finished member result to the leader. Queues the report when the leader is busy;
 * otherwise wakes the leader immediately with it.
 */
export async function reportMemberToLeader(
  teamId: string,
  member: AgentTeamMemberRow,
  finalOutput: string
): Promise<void> {
  const leader = db.listAgentTeamMembers(teamId).find((m) => m.role === 'leader');
  if (!leader) return;

  // Never report a completion for the leader about itself.
  if (leader.id === member.id) return;

  await deliverToLeader({
    teamId,
    leaderId: leader.id,
    senderMemberId: member.id,
    senderName: member.name,
    message: `Task report from ${member.name}:\n\n${finalOutput}`,
  });
}

/** Delivers a message to the leader: queues while busy, else runs a leader turn now. */
export async function deliverToLeader(params: {
  teamId: string;
  leaderId: string;
  message: string;
  senderMemberId?: string;
  senderName?: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  const leader = requireMember(params.teamId, params.leaderId);
  if (leader.role !== 'leader') {
    throw new Error('deliverToLeader called for a non-leader agent.');
  }

  if (isAgentRunning(leader.id)) {
    enqueueMessage({
      teamId: params.teamId,
      senderMemberId: params.senderMemberId || '',
      senderName: params.senderName || 'team',
      recipientMemberId: leader.id,
      message: params.message,
    });
    return { queued: true, running: true } as DeliveryResult;
  }

  return runLeaderFromMessage({
    teamId: params.teamId,
    leader,
    message: params.message,
    workspace: resolveWorkspace(params.workspace),
    signal: params.signal,
  });
}

async function runLeaderFromMessage(params: {
  teamId: string;
  leader: AgentTeamMemberRow;
  message?: string;
  queuedText?: string;
  workspace: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  markAgentActuallyRunning(params.leader.id, params.teamId);
  setStatus(params.leader.id, params.teamId, 'working');

  const run = (async (): Promise<DeliveryResult> => {
    let lastReply = '';
    try {
      let seed = params.message;
      let queuedText = params.queuedText;
      let guard = 0;

      for (;;) {
        guard++;
        if (guard > 100) break; // safety valve against runaway delegation loops

        const result = await runAgentTurn({
          teamId: params.teamId,
          member: params.leader,
          role: 'leader',
          seedPrompt: seed,
          queuedReportsText: queuedText,
          workspace: params.workspace,
          signal: params.signal,
        });
        lastReply = result.finalOutput || lastReply;
        if (result.status !== 'completed') break;

        // Leader finished this turn — flush ALL queued reports in one batch and continue.
        const drained = drainAsBatch(params.teamId, params.leader.id);
        if (!drained) break;

        seed = undefined;
        queuedText = drained.text;
        setStatus(params.leader.id, params.teamId, 'working');
      }

      setStatus(params.leader.id, params.teamId, 'idle');
      return { running: false, reply: lastReply };
    } catch (err: any) {
      setStatus(params.leader.id, params.teamId, 'failed');
      throw err;
    } finally {
      markAgentActuallyStopped(params.leader.id);
      activeRuns.delete(params.leader.id);
    }
  })();

  activeRuns.set(params.leader.id, run);
  return run;
}

/** Starts (or continues) a leader run with a user prompt from the main chat UI. */
export async function startLeaderFromUser(params: {
  teamId: string;
  leaderId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  const leader = requireMember(params.teamId, params.leaderId);
  if (isAgentRunning(leader.id)) {
    // Queue the user prompt behind the current run so it is delivered next turn.
    enqueueMessage({
      teamId: params.teamId,
      senderMemberId: '',
      senderName: 'user',
      recipientMemberId: leader.id,
      message: params.message,
    });
    return { running: true };
  }
  return runLeaderFromMessage({
    teamId: params.teamId,
    leader,
    message: params.message,
    workspace: resolveWorkspace(params.workspace),
    signal: params.signal,
  });
}

/** Sends a direct user prompt to a member (member card input in the UI). */
export async function startMemberFromUser(params: {
  teamId: string;
  memberId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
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

/** Convenience used by the leader tool to dispatch a task to a member. */
export async function startMemberFromLeader(params: {
  teamId: string;
  leaderId: string;
  leaderName: string;
  memberId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  return deliverToMember({
    teamId: params.teamId,
    memberId: params.memberId,
    message: params.message,
    senderMemberId: params.leaderId,
    senderName: params.leaderName,
    workspace: params.workspace,
    signal: params.signal,
  });
}

/** Starts whatever agent clicked "send" in the UI, based on its role. */
export async function startAgentFromUser(params: {
  teamId: string;
  agentId: string;
  message: string;
  workspace?: string;
  signal?: AbortSignal;
}): Promise<DeliveryResult> {
  const agent = requireMember(params.teamId, params.agentId);
  if (agent.role === 'leader') {
    return startLeaderFromUser({
      teamId: params.teamId,
      leaderId: agent.id,
      message: params.message,
      workspace: params.workspace,
      signal: params.signal,
    });
  }
  return startMemberFromUser({
    teamId: params.teamId,
    memberId: agent.id,
    message: params.message,
    workspace: params.workspace,
    signal: params.signal,
  });
}