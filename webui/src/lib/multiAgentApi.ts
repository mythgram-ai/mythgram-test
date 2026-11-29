export interface MultiAgentMember {
  agent_id: string;
  name: string;
  role: 'member';
  description: string;
  system_prompt: string;
  logo: string;
  sort_order: number;
  thread: MultiAgentThread | null;
  status: AgentStatus;
}

export interface MultiAgentLeader {
  agent_id: string;
  name: string;
  role: 'leader';
  description: string;
  system_prompt: string;
  logo: string;
  thread: MultiAgentThread | null;
  status: AgentStatus;
}

export interface MultiAgentThread {
  id: string;
  team_id: string;
  agent_id: string;
  agent_role: 'leader' | 'member';
  agent_name: string;
  status: 'idle' | 'running' | 'completed' | 'aborted' | 'error';
  context_tokens: number;
  created_at: number;
  updated_at: number;
  isRunning?: boolean;
}

export interface AgentStatus {
  agent_id: string;
  name: string;
  role: 'leader' | 'member';
  status:
    | 'working'
    | 'idle'
    | 'waiting'
    | 'completed'
    | 'failed'
    | 'aborted'
    | 'unknown';
  queued_messages: number;
  last_activity_at: number | null;
}

export interface MultiAgentConversation {
  id: string;
  team_id: string;
  thread_id: string;
  from_agent_id: string;
  from_agent_name: string;
  from_agent_role: 'leader' | 'member';
  to_agent_id: string;
  to_agent_name: string;
  to_agent_role: 'leader' | 'member';
  kind: 'task' | 'message' | 'report' | 'peer';
  content: string;
  created_at: number;
}

export interface MultiAgentTeamView {
  ok: boolean;
  team: { id: string; name: string; description: string; created_at: number; updated_at: number };
  leader: MultiAgentLeader;
  members: MultiAgentMember[];
  agents: (MultiAgentLeader | MultiAgentMember)[];
  conversations: MultiAgentConversation[];
  settings: { agentToAgent: boolean };
}

export interface MultiAgentTeamSummary {
  id: string;
  name: string;
  description: string;
  leader_name: string;
  leader_id: string;
  leader_logo: string | null;
  member_count: number;
  running_count: number;
  creating_at: number;
  updated_at: number;
  members: { agent_id: string; name: string; description: string; status: string }[];
}

export interface MultiAgentMemberInput {
  id?: string;
  name: string;
  description: string;
  systemPrompt: string;
  logoDataUrl?: string;
  useDefaultLogo?: boolean;
}

export interface MultiAgentTeamInput {
  id?: string;
  name: string;
  description: string;
  leaderName: string;
  leaderDescription: string;
  leaderSystemPrompt: string;
  leaderLogoDataUrl?: string;
  useDefaultLeaderLogo?: boolean;
  members?: MultiAgentMemberInput[];
}

export async function fetchMultiAgentSettings(): Promise<{ agentToAgent: boolean }> {
  try {
    const res = await fetch('/api/multi-agent/settings');
    const data = await res.json();
    return data.settings || { agentToAgent: false };
  } catch {
    return { agentToAgent: false };
  }
}

export async function updateMultiAgentSettings(
  patch: Partial<{ agentToAgent: boolean }>
): Promise<{ agentToAgent: boolean }> {
  const res = await fetch('/api/multi-agent/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await res.json();
  return data.settings || { agentToAgent: false };
}

export async function fetchMultiAgentTeams(): Promise<MultiAgentTeamSummary[]> {
  try {
    const res = await fetch('/api/multi-agent/teams');
    const data = await res.json();
    return Array.isArray(data.teams) ? data.teams : [];
  } catch {
    return [];
  }
}

export async function fetchMultiAgentTeam(teamId: string): Promise<MultiAgentTeamView | null> {
  try {
    const res = await fetch(`/api/multi-agent/teams/${encodeURIComponent(teamId)}`);
    const data = await res.json();
    return data.ok ? (data as MultiAgentTeamView) : null;
  } catch {
    return null;
  }
}

export async function saveMultiAgentTeam(
  input: MultiAgentTeamInput
): Promise<{ ok: boolean; error?: string; team?: any }> {
  const res = await fetch('/api/multi-agent/teams', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return res.json();
}

export async function deleteMultiAgentTeam(teamId: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/multi-agent/teams/${encodeURIComponent(teamId)}`, {
    method: 'DELETE',
  });
  return res.json();
}

export async function deleteMultiAgentMember(
  teamId: string,
  memberId: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `/api/multi-agent/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberId)}`,
    { method: 'DELETE' }
  );
  return res.json();
}

export async function sendMultiAgentMessage(
  teamId: string,
  agentId: string,
  message: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/multi-agent/teams/${encodeURIComponent(teamId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId, message }),
  });
  return res.json();
}

export async function abortMultiAgentAgent(teamId: string, agentId: string) {
  await fetch(
    `/api/multi-agent/teams/${encodeURIComponent(teamId)}/agents/${encodeURIComponent(
      agentId
    )}/abort`,
    { method: 'POST' }
  );
}

export const DEFAULT_MULTI_AGENT_LOGO = '/multi-agent-logo.svg';