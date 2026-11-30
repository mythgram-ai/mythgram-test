import { db } from '../../db/index.js';
import type { AgentTeamMemberRow } from '../../db/index.js';
import type { TeamAgentStatus, TeamRosterEntry } from '../types.js';

export type TeamToolRole = 'leader' | 'member';

/**
 * Extra context handed to the multi-agent tools. It is layered on top of the standard
 * `ToolContext` (sessionId, workspace, signal, ...) inside every leader/member tool call.
 */
export interface MultiAgentToolContext {
  teamId: string;
  /** Id of the agent (leader or member) currently executing the tool call. */
  agentId: string;
  role: TeamToolRole;
  agentName: string;
}

export function listTeamRowMembers(teamId: string): AgentTeamMemberRow[] {
  return db.listAgentTeamMembers(teamId);
}

export function findMemberByExactId(
  teamId: string,
  agentId: string
): AgentTeamMemberRow | null {
  return listTeamRowMembers(teamId).find((m) => m.id === agentId) || null;
}

export function normalizeStatus(raw?: string | null): TeamAgentStatus {
  switch (raw) {
    case 'working':
    case 'waiting':
    case 'completed':
    case 'failed':
      return raw;
    default:
      return 'idle';
  }
}

/** Builds the roster returned to agents — never includes any system prompt. */
export function buildRoster(
  teamId: string,
  statusOverrides?: Map<string, TeamAgentStatus>
): TeamRosterEntry[] {
  return listTeamRowMembers(teamId).map((m) => ({
    agent_id: m.id,
    name: m.name,
    role: m.role === 'leader' ? 'leader' : 'member',
    description: m.description,
    status: statusOverrides?.get(m.id) || normalizeStatus(m.status),
  }));
}

export function describeRoster(entries: TeamRosterEntry[]): string {
  const leader = entries.find((e) => e.role === 'leader');
  const members = entries.filter((e) => e.role === 'member');
  const lines: string[] = [];
  if (leader) {
    lines.push(
      `Leader: ${leader.name} (agent_id: ${leader.agent_id}) — ${leader.description || 'no description'} [status: ${leader.status}]`
    );
  }
  if (members.length > 0) {
    lines.push('Members:');
    for (const m of members) {
      lines.push(
        `- ${m.name} (agent_id: ${m.agent_id}) — ${m.description || 'no description'} [status: ${m.status}]`
      );
    }
  } else {
    lines.push('Members: none yet.');
  }
  return lines.join('\n');
}