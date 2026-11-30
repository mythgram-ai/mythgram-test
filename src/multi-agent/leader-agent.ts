import { getMultiAgentTeam, MULTI_AGENT_LEADER_ID } from './index.js';
import { runMultiAgentAgentTurn } from './runtime.js';

/**
 * Runs the team leader as a persistent full-runtime agent on the chat's main stream.
 * The leader uses every native tool and the user-selected context management method.
 */
export async function runLeaderAgentLoop(chatId: string, teamId: string): Promise<void> {
  const team = await getMultiAgentTeam(teamId);
  if (!team) throw new Error('Multi-agent team not found.');

  await runMultiAgentAgentTurn({
    chatId,
    teamId,
    teamName: team.name,
    streamId: chatId,
    agentId: MULTI_AGENT_LEADER_ID,
    agentName: team.leader.name,
    systemPrompt: team.leader.system_prompt,
    isLeader: true,
  });
}
