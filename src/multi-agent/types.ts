import { z } from 'zod';

/** A team member as exposed to the UI/API (never leaks other members' system prompts). */
export interface TeamAgentView {
  id: string;
  team_id: string;
  role: 'leader' | 'member';
  name: string;
  description: string;
  system_prompt: string;
  tools: string[];
  logo: string;
  position: number;
  status: TeamAgentStatus;
  created_at: number;
  updated_at: number;
}

export interface TeamView {
  id: string;
  name: string;
  description: string;
  logo: string;
  agent_to_agent: boolean;
  is_active: boolean;
  leader: TeamAgentView | null;
  members: TeamAgentView[];
  created_at: number;
  updated_at: number;
}

export type TeamAgentStatus = 'idle' | 'working' | 'waiting' | 'completed' | 'failed';

/** Roster entry returned to agents — deliberately omits `system_prompt`. */
export interface TeamRosterEntry {
  agent_id: string;
  name: string;
  role: 'leader' | 'member';
  description: string;
  status: TeamAgentStatus;
}

export interface QueuedLeaderMessage {
  id: string;
  sender_member_id: string;
  sender_name: string;
  message: string;
  created_at: number;
}

/** Normalized input used by both the API layer and the tools when creating agents. */
export const teamAgentInputSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(2000).optional().default(''),
  system_prompt: z.string().min(1),
  tools: z.array(z.string()).optional(),
  logo_data_url: z.string().optional(),
});

export type TeamAgentInput = z.infer<typeof teamAgentInputSchema>;