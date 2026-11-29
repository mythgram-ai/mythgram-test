import { db, MultiAgentThreadRow } from '../db/index.js';
import { getAgentStatus, isAgentRunning } from './engine.js';
import { getMultiAgentSettings } from './index.js';
import { leaderAgentId } from './index.js';
import type { StreamEvent } from '../agents/agent.js';

/**
 * Builds the complete team view the Multi-Agent dashboard renders: team metadata, the
 * roster (leader + members), each agent's thread + status, queue size, and the
 * agent-to-agent settings.
 */
export function getMultiAgentTeamView(teamId: string) {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return null;

  const members = db.listMultiAgentMembers(teamId);
  const threads = db.listMultiAgentThreads(teamId);
  const threadByAgent = new Map<string, MultiAgentThreadRow>(
    threads.map((t) => [t.agent_id, t])
  );
  const settings = getMultiAgentSettings();

  const leaderAgentIdValue = leaderAgentId(team.id);
  const leaderThread = threadByAgent.get(leaderAgentIdValue) || null;

  const leader = {
    agent_id: leaderAgentIdValue,
    name: team.leader_name,
    role: 'leader' as const,
    description: team.leader_description,
    system_prompt: team.leader_system_prompt,
    logo: team.leader_logo
      ? `/api/multi-agent/teams/${team.id}/leader-logo?v=${team.updated_at}`
      : '/multi-agent-logo.svg',
    thread: leaderThread
      ? {
          ...leaderThread,
          isRunning: isAgentRunning(teamId, leaderAgentIdValue),
        }
      : null,
    status: getAgentStatus(teamId, leaderAgentIdValue),
  };

  const memberViews = members.map((m) => {
    const thread = threadByAgent.get(m.id) || null;
    return {
      agent_id: m.id,
      name: m.name,
      role: 'member' as const,
      description: m.description,
      system_prompt: m.system_prompt,
      logo: m.logo
        ? `/api/multi-agent/${m.id}/logo?v=${m.updated_at}`
        : '/multi-agent-logo.svg',
      sort_order: m.sort_order,
      thread: thread
        ? { ...thread, isRunning: isAgentRunning(teamId, m.id) }
        : null,
      status: getAgentStatus(teamId, m.id),
    };
  });

  return {
    team: {
      id: team.id,
      name: team.name,
      description: team.description,
      created_at: team.created_at,
      updated_at: team.updated_at,
    },
    leader,
    members: memberViews,
    agents: [leader, ...memberViews],
    conversations: db.listMultiAgentConversations(teamId, 200),
    settings,
  };
}

/**
 * Normalizes an `agentEvents` StreamEvent into the shape the multi-agent UI expects.
 * The thread id is kept so the UI can route a single agent's chat.
 */
export function extractMultiAgentStreamEvent(evt: StreamEvent) {
  return {
    type: evt.type,
    threadId: evt.sessionId,
    payload: evt.payload,
    timestamp: evt.timestamp,
  };
}