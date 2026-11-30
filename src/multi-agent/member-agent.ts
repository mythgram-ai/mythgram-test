import { getMultiAgentTeam, multiAgentStreamId } from './index.js';
import { runMultiAgentAgentTurn } from './runtime.js';

/**
 * Runs a team member as a persistent full-runtime agent on its own stream.
 * Members use every native tool and the user-selected context management method.
 */
export async function runMemberAgentLoop(
  chatId: string,
  teamId: string,
  memberId: string
): Promise<void> {
  const team = await getMultiAgentTeam(teamId);
  if (!team) throw new Error('Multi-agent team not found.');

  const member = team.members.find((m) => m.id === memberId);
  if (!member) throw new Error('Team member not found.');

  await runMultiAgentAgentTurn({
    chatId,
    teamId,
    teamName: team.name,
    streamId: multiAgentStreamId(chatId, memberId),
    agentId: member.id,
    agentName: member.name,
    systemPrompt: member.system_prompt,
    isLeader: false,
  });
}
