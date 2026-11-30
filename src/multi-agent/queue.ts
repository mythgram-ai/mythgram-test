import { db } from '../db/index.js';
import type { AgentTeamQueueRow } from '../db/index.js';
import { multiAgentEvents } from './events.js';
import type { QueuedLeaderMessage } from './types.js';

/**
 * Leader message queue engine (`src/multi-agent/queue.ts`).
 *
 * Design contract from the spec:
 * - When a member reports back to the leader while the leader is *working*, the report is
 *   queued and the member's `message_team_leader` call returns immediately (the member is
 *   never blocked waiting for the leader).
 * - When the leader finishes its current work turn, ALL queued reports are flushed to the
 *   leader in a single batch — never one-by-one with waiting in between.
 * - If the leader polls `get_team_members_status` while working, the pending queue is
 *   returned alongside the tool result.
 *
 * State is held in RAM and persisted to SQLite through the shared db layer so a browser
 * refresh (or a process restart) never loses an undelivered report.
 */

/** Members currently executing a turn (keys are team member ids). */
const workingAgents = new Set<string>();

export function markAgentWorking(agentId: string): void {
  workingAgents.add(agentId);
}

export function markAgentIdle(agentId: string): void {
  workingAgents.delete(agentId);
}

export function isAgentWorking(agentId: string): boolean {
  return workingAgents.has(agentId);
}

/**
 * Enqueues a message addressed to a specific recipient (the leader, or a peer when
 * agent-to-agent messaging is enabled). Returns immediately.
 */
export function enqueueMessage(params: {
  teamId: string;
  senderMemberId: string;
  senderName: string;
  recipientMemberId: string;
  message: string;
}): QueuedLeaderMessage {
  const now = Date.now();
  const id = `queue_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const row: AgentTeamQueueRow = {
    id,
    team_id: params.teamId,
    sender_member_id: params.senderMemberId,
    sender_name: params.senderName,
    recipient_member_id: params.recipientMemberId,
    message: params.message,
    status: 'pending',
    created_at: now,
    updated_at: now,
  };
  db.enqueueAgentTeamMessage(row);

  multiAgentEvents.emit({
    type: 'agent_status',
    teamId: params.teamId,
    targetId: params.recipientMemberId,
    payload: {
      agentId: params.recipientMemberId,
      status: isAgentWorking(params.recipientMemberId) ? 'working' : 'waiting',
      queuedMessageId: id,
      queuedFrom: params.senderName,
    },
    timestamp: now,
  });

  return {
    id,
    sender_member_id: params.senderMemberId,
    sender_name: params.senderName,
    message: params.message,
    created_at: now,
  };
}

export function getPendingMessages(
  teamId: string,
  recipientId: string
): QueuedLeaderMessage[] {
  return db.listPendingAgentTeamQueue(teamId, recipientId).map((row) => ({
    id: row.id,
    sender_member_id: row.sender_member_id,
    sender_name: row.sender_name,
    message: row.message,
    created_at: row.created_at,
  }));
}

export function hasPendingMessages(teamId: string, recipientId: string): boolean {
  return db.listPendingAgentTeamQueue(teamId, recipientId).length > 0;
}

/** Marks the given queue entries delivered so they are never replayed. */
export function markMessagesDelivered(ids: string[]): void {
  db.markAgentTeamQueueDelivered(ids);
}

/**
 * Drains every pending message for `recipientId` in one atomic batch and returns them as a
 * single formatted block ready to be injected into the recipient's next turn. Returns null
 * when nothing is pending.
 *
 * All pending reports are delivered together in one call (no per-message waiting).
 */
export function drainAsBatch(
  teamId: string,
  recipientId: string
): { text: string; ids: string[]; messages: QueuedLeaderMessage[] } | null {
  const pending = getPendingMessages(teamId, recipientId);
  if (pending.length === 0) return null;

  const ids = pending.map((m) => m.id);
  markMessagesDelivered(ids);

  const text = formatQueuedBatch(pending);

  multiAgentEvents.emit({
    type: 'queue_delivered',
    teamId,
    targetId: recipientId,
    payload: {
      agentId: recipientId,
      deliveredCount: pending.length,
      messages: pending,
    },
    timestamp: Date.now(),
  });

  return { text, ids, messages: pending };
}

/** Formats a batch of queued member reports for injection into the leader's context. */
export function formatQueuedBatch(messages: QueuedLeaderMessage[]): string {
  if (messages.length === 0) return '';
  const blocks = messages
    .map(
      (m, idx) =>
        `--- Report ${idx + 1} of ${messages.length} from ${
          m.sender_name || 'team member'
        } (agent_id: ${m.sender_member_id}) ---\n${m.message}`
    )
    .join('\n\n');
  return `[Queued team reports delivered together. ${messages.length} message(s) from your team arrived while you were working.]\n\n${blocks}`;
}

/** Clears any in-memory work markers (used on profile switch / shutdown). */
export function resetQueueRuntime(): void {
  workingAgents.clear();
}