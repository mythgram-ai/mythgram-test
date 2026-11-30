import type { TeamAgentStatus } from './types.js';

/**
 * Stream event shape for multi-agent team runs.
 *
 * Every event carries the `targetId` (the leader/member agent id whose conversation stream
 * it belongs to) plus the owning `teamId`, so the UI can subscribe once per team and route
 * deltas to the correct agent card. The set of `type` values intentionally mirrors the main
 * agent's `StreamEvent` types so the chat renderer can be reused unchanged.
 */
export interface MultiAgentStreamEvent {
  type:
    | 'assistant_start'
    | 'assistant_delta'
    | 'assistant_reasoning'
    | 'assistant_done'
    | 'tool_call_start'
    | 'tool_call_done'
    | 'agent_status'
    | 'queue_delivered'
    | 'error'
    | 'network_waiting'
    | 'ui_action'
    | 'interactive_request'
    | 'interactive_resolved'
    | 'context_management';
  teamId: string;
  /** Leader member id or member id whose stream this event belongs to. */
  targetId: string;
  payload: any;
  timestamp: number;
}

type Subscriber = (event: MultiAgentStreamEvent) => void;

class MultiAgentEventBus {
  private teamSubscribers = new Map<string, Set<Subscriber>>();

  public subscribeTeam(teamId: string, cb: Subscriber): () => void {
    let set = this.teamSubscribers.get(teamId);
    if (!set) {
      set = new Set();
      this.teamSubscribers.set(teamId, set);
    }
    set.add(cb);
    return () => {
      set?.delete(cb);
      if (set && set.size === 0) this.teamSubscribers.delete(teamId);
    };
  }

  public emit(event: MultiAgentStreamEvent) {
    const set = this.teamSubscribers.get(event.teamId);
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

/** Emits a status change for one agent so the UI can update cards instantly. */
export function emitAgentStatus(
  teamId: string,
  targetId: string,
  status: TeamAgentStatus,
  extra: Record<string, any> = {}
) {
  multiAgentEvents.emit({
    type: 'agent_status',
    teamId,
    targetId,
    payload: { agentId: targetId, status, ...extra },
    timestamp: Date.now(),
  });
}