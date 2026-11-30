import {
  db,
  MultiAgentConversationRow,
  MultiAgentQueueRow,
  MultiAgentRole,
  MultiAgentThreadRow,
} from '../db/index.js';
import { leaderAgentId } from './index.js';

/**
 * Team-level live event bus for the multi-agent dashboard.
 * Every agent thread also streams through the regular `agentEvents` bus keyed by its
 * thread id, so a single agent chat can replay exactly like a normal chat session.
 */
export interface MultiAgentStreamEvent {
  type: string;
  teamId: string;
  payload: any;
  timestamp: number;
}

type MultiAgentSubscriber = (event: MultiAgentStreamEvent) => void;

class MultiAgentEventBus {
  private subscribers: Map<string, Set<MultiAgentSubscriber>> = new Map();

  public subscribe(teamId: string, cb: MultiAgentSubscriber): () => void {
    let set = this.subscribers.get(teamId);
    if (!set) {
      set = new Set();
      this.subscribers.set(teamId, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) this.subscribers.delete(teamId);
    };
  }

  public emit(event: MultiAgentStreamEvent) {
    const set = this.subscribers.get(event.teamId);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(event);
      } catch {
        // ignore subscriber errors
      }
    }
  }
}

export const multiAgentEvents = new MultiAgentEventBus();

export function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function emit(teamId: string, type: string, payload: any) {
  multiAgentEvents.emit({ type, teamId, payload, timestamp: Date.now() });
}

export function sanitizeToolResultForTransport(result: any): any {
  if (!result || Array.isArray(result) || typeof result !== 'object') return result;
  const copy: any = { ...result };
  if (typeof copy.data_url === 'string' && copy.data_url.length > 500) {
    copy.data_url = '[image_data_attached_as_vision_input]';
  }
  return copy;
}

// ==================== THREAD HELPERS ====================

export interface AgentRef {
  agentId: string;
  name: string;
  role: MultiAgentRole;
}

export function getThreadForAgent(teamId: string, agentId: string): MultiAgentThreadRow | null {
  return db.getMultiAgentThreadByAgent(teamId, agentId);
}

export function resolveAgentRef(teamId: string, agentId: string): AgentRef | null {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return null;
  if (agentId === leaderAgentId(teamId)) {
    return { agentId, name: team.leader_name, role: 'leader' };
  }
  const member = db.getMultiAgentMember(agentId);
  if (member && member.team_id === teamId) {
    return { agentId, name: member.name, role: 'member' };
  }
  return null;
}

export function listAgentRefs(teamId: string): AgentRef[] {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return [];
  const refs: AgentRef[] = [
    { agentId: leaderAgentId(teamId), name: team.leader_name, role: 'leader' },
  ];
  for (const member of db.listMultiAgentMembers(teamId)) {
    refs.push({ agentId: member.id, name: member.name, role: 'member' });
  }
  return refs;
}

/**
 * Records one delivered agent-to-agent message. Only one copy of the row is stored and
 * rendered inside the receiving agent's thread, so a chat never shows duplicated bubbles.
 */
export function recordConversation(params: {
  teamId: string;
  toThreadId: string;
  from: AgentRef;
  to: AgentRef;
  kind: MultiAgentConversationRow['kind'];
  content: string;
}): MultiAgentConversationRow {
  const entry: MultiAgentConversationRow = {
    id: generateId('maconv'),
    team_id: params.teamId,
    thread_id: params.toThreadId,
    from_agent_id: params.from.agentId,
    from_agent_name: params.from.name,
    from_agent_role: params.from.role,
    to_agent_id: params.to.agentId,
    to_agent_name: params.to.name,
    to_agent_role: params.to.role,
    kind: params.kind,
    content: params.content,
    created_at: Date.now(),
  };
  db.insertMultiAgentConversation(entry);
  emit(params.teamId, 'conversation', { conversation: entry });
  return entry;
}

// ==================== PER-AGENT INBOX QUEUE ====================

export interface QueuedMessageInput {
  teamId: string;
  to: AgentRef;
  from: AgentRef;
  kind: MultiAgentQueueRow['kind'];
  content: string;
}

/**
 * Queues a message/report that could not be delivered because the recipient is busy.
 * The recipient drains its own inbox the next time it is about to idle or when status
 * is checked, so nothing is ever lost while an agent is mid-task.
 */
export function enqueueForAgent(input: QueuedMessageInput): MultiAgentQueueRow {
  const entry: MultiAgentQueueRow = {
    id: generateId('maqueue'),
    team_id: input.teamId,
    to_agent_id: input.to.agentId,
    to_agent_name: input.to.name,
    from_agent_id: input.from.agentId,
    from_agent_name: input.from.name,
    from_agent_role: input.from.role,
    kind: input.kind,
    content: input.content,
    status: 'pending',
    created_at: Date.now(),
    delivered_at: null,
  };
  db.enqueueMultiAgentMessage(entry);
  emit(input.teamId, 'queue_added', { item: entry });
  return entry;
}

/** Backwards-compatible alias: queueing always targets a busy recipient. */
export const enqueueForLeader = (input: {
  teamId: string;
  from: AgentRef;
  kind: MultiAgentQueueRow['kind'];
  content: string;
}) => {
  const leader = resolveAgentRef(input.teamId, leaderAgentId(input.teamId));
  if (!leader) throw new Error('Team leader not found.');
  return enqueueForAgent({
    teamId: input.teamId,
    to: leader,
    from: input.from,
    kind: input.kind,
    content: input.content,
  });
};

export function pendingQueueSize(teamId: string, toAgentId?: string): number {
  return db.listPendingMultiAgentQueue(teamId, toAgentId).length;
}

/** Formats all pending queue items into one combined block for a single delivery. */
export function formatQueueBlock(items: MultiAgentQueueRow[]): string {
  if (items.length === 0) return '';
  const lines = items.map((item) => {
    const kindLabel =
      item.kind === 'report'
        ? 'Task completion report'
        : item.kind === 'task'
        ? 'Task assignment'
        : item.kind === 'peer'
        ? 'Message from a teammate'
        : 'Message';
    return `--- ${kindLabel} from ${item.from_agent_name} (agent_id: ${item.from_agent_id}, role: ${item.from_agent_role}) ---\n${item.content}`;
  });
  return `### Queued messages delivered while you were working
You were busy, so these ${items.length} message(s) were queued. They are delivered together below in the order they arrived.

${lines.join('\n\n')}`;
}

/**
 * Drains every pending queued message for one agent and returns them as one block.
 * Nothing is marked delivered until the caller actually hands it to the model.
 */
export function drainQueue(teamId: string, toAgentId: string): {
  items: MultiAgentQueueRow[];
  block: string;
} {
  const items = db.listPendingMultiAgentQueue(teamId, toAgentId);
  return { items, block: formatQueueBlock(items) };
}

export function markQueueDelivered(items: MultiAgentQueueRow[]): void {
  if (items.length === 0) return;
  db.markMultiAgentQueueDelivered(items.map((i) => i.id));
  emit(items[0].team_id, 'queue_delivered', { ids: items.map((i) => i.id) });
}