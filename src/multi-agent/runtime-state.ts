/**
 * Lightweight in-RAM registry of which multi-agent agents are actively executing a turn.
 *
 * The SQLite `status` column is only flushed every 2 seconds, so live "is this agent
 * working right now?" checks read from this map instead. The map is also used by the queue
 * engine to decide whether a report should be delivered immediately or queued.
 */

const runningAgents = new Map<string, { teamId: string; startedAt: number }>();

export function markAgentActuallyRunning(agentId: string, teamId: string): void {
  runningAgents.set(agentId, { teamId, startedAt: Date.now() });
}

export function markAgentActuallyStopped(agentId: string): void {
  runningAgents.delete(agentId);
}

export function isAgentActuallyRunning(agentId: string): boolean {
  return runningAgents.has(agentId);
}

export function getRunningAgentIds(teamId?: string): string[] {
  const ids: string[] = [];
  for (const [id, info] of runningAgents.entries()) {
    if (!teamId || info.teamId === teamId) ids.push(id);
  }
  return ids;
}

export function resetRuntimeState(): void {
  runningAgents.clear();
}