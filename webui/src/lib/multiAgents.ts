export interface MultiAgentMemberView {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  logo: string;
  created_at?: number;
  updated_at?: number;
}

export interface MultiAgentLeaderView {
  name: string;
  description: string;
  system_prompt: string;
  logo: string;
}

export interface MultiAgentTeamView {
  id: string;
  name: string;
  description: string;
  logo: string;
  leader: MultiAgentLeaderView;
  members: MultiAgentMemberView[];
  is_active: boolean;
  created_at: number;
  updated_at: number;
}

export interface MultiAgentAgentView {
  agentId: string;
  name: string;
  description: string;
  logo: string;
  isLeader: boolean;
}

export const MULTI_AGENT_LEADER_ID = 'leader';
export const DEFAULT_AGENT_LOGO = '/logo.svg';

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}
