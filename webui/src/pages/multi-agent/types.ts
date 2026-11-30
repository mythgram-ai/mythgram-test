export interface TeamAgent {
  id: string;
  team_id: string;
  role: 'leader' | 'member';
  name: string;
  description: string;
  system_prompt: string;
  tools: string[];
  logo: string;
  position: number;
  status: 'idle' | 'working' | 'waiting' | 'completed' | 'failed';
  created_at: number;
  updated_at: number;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  logo: string;
  agent_to_agent: boolean;
  is_active: boolean;
  leader: TeamAgent | null;
  members: TeamAgent[];
  created_at: number;
  updated_at: number;
}

export interface ToolOption {
  name: string;
  description: string;
}

export interface MultiAgentMessage {
  id: string;
  session_id: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  tool_calls?: string;
  tool_call_id?: string;
  name?: string;
  created_at: number;
}

export interface AgentActivity {
  id: string;
  session_id: string;
  tool_call_id: string;
  tool_name: string;
  args_json: string;
  result_json: string;
  status: 'running' | 'completed' | 'error';
  created_at: number;
  updated_at: number;
}

export const DEFAULT_LOGO = '/logo.svg';
export const MAX_LOGO_FILE_BYTES = 2 * 1024 * 1024;

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'working':
      return 'Working';
    case 'waiting':
      return 'Waiting';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    default:
      return 'Idle';
  }
}