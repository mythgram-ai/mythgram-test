import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MultiAgentPersona, MultiAgentTeam } from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let basePromptCache: string | null = null;

/**
 * Loads the exact same Mythgram base system prompt used by the main agent so the
 * multi-agent leader and every member inherit all 35+ native tools, MCP tools,
 * connector tools and the full runtime rules. Memory is intentionally NOT injected.
 */
export async function loadMultiAgentBasePrompt(workspace: string): Promise<string> {
  if (basePromptCache === null) {
    try {
      const raw = await fs.readFile(
        path.join(__dirname, '..', 'agents', 'prompt', 'system-prompt.md'),
        'utf-8'
      );
      basePromptCache = raw;
    } catch {
      basePromptCache = '';
    }
  }
  const base = basePromptCache
    ? basePromptCache.replace(/\$\{workspaceRoot\}/g, workspace)
    : `You are Mythgram, an autonomous AI agent. Active workspace: ${workspace}`;
  return base;
}

export function buildLeaderSystemPrompt(params: {
  basePrompt: string;
  team: MultiAgentTeam;
  workspace: string;
}): string {
  const { basePrompt, team, workspace } = params;
  const roster =
    team.members.length > 0
      ? team.members
          .map(
            (m, i) =>
              `${i + 1}. **${m.name}** — ${m.description || 'Team member'}`
          )
          .join('\n')
      : 'No team members have been added yet. Do all of the work yourself.';

  return `${basePrompt}

## Multi-Agent Team: ${team.name}
You are the **team leader** of the multi-agent team "${team.name}".
Team description: ${team.description || 'No description provided.'}
Active workspace root: ${workspace}

### Your Team
${roster}

### How a Multi-Agent Team Works
- You are a full Mythgram agent, not a sub-agent. You have every native tool, MCP tool and connector tool available.
- Every team member is also a full agent with the same tools and its own persistent chat history in this session.
- Hand off work with the \`hand_off_to_team_member\` tool. Include complete context in \`task\`: the goal, constraints, exact absolute file paths, and what the member must return.
- Members can also talk to each other with \`hand_off_to_team_member\` when that helps, and the leader is reachable with \`hand_off_to_team_leader\`.
- By default a hand-off runs the member synchronously and returns its final answer to you. Set \`wait_for_output\` to false to let it run in the background and read the result later with \`read_team_member_output\`.
- Use \`list_team_members\` to refresh the roster at any time.
- Integrate the members' results into one clear final answer for the user. Never claim work was done that a member did not confirm.

### Leader Instructions
${team.leader.system_prompt}

Remember: always use absolute file paths, keep working autonomously until the request is fully complete, and finish with a concise summary for the user.`;
}

export function buildMemberSystemPrompt(params: {
  basePrompt: string;
  team: MultiAgentTeam;
  persona: MultiAgentPersona;
  workspace: string;
}): string {
  const { basePrompt, team, persona, workspace } = params;
  const roster = team.members
    .filter((m) => m.id !== persona.id)
    .map((m, i) => `${i + 1}. **${m.name}** — ${m.description || 'Team member'}`)
    .join('\n');

  return `${basePrompt}

## Multi-Agent Team: ${team.name}
You are **${persona.name}**, a team member of the multi-agent team "${team.name}".
Team description: ${team.description || 'No description provided.'}
Your role description: ${persona.description || 'Team member'}
Active workspace root: ${workspace}
Team leader: ${team.leader.name}

### Teammates You Can Hand Off To
- **${team.leader.name}** (team leader) — use \`hand_off_to_team_leader\` to escalate questions or report completion.
${roster ? roster + '\n- Use `hand_off_to_team_member` to pass work to another member.' : '- No other members yet.'}

### How a Multi-Agent Team Works
- You are a full Mythgram agent, not a sub-agent. You have every native tool, MCP tool and connector tool available.
- Your chat history in this team session is persistent: the user can open your chat directly and talk to you.
- When the team leader hands you a task, it arrives as a user message. Complete it end-to-end, then reply with a complete, self-contained final answer (results, file paths, and anything the leader still needs to decide).
- Keep answers actionable and do not invent results.

### Member Instructions
${persona.system_prompt}

Remember: always use absolute file paths and keep working autonomously until your part of the task is fully complete.`;
}