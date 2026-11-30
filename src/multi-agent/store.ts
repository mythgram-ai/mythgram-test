import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { db } from '../db/index.js';
import type { AgentTeamMemberRow, AgentTeamRow } from '../db/index.js';
import { getDataDir } from '../datadir/index.js';
import type { TeamAgentInput, TeamAgentView, TeamView } from './types.js';

export const DEFAULT_TEAM_LOGO = '/logo.svg';
const MAX_LOGO_BYTES = 4 * 1024 * 1024;
const AGENT_TO_AGENT_SETTING = 'multi_agent_a2a_enabled';

const LOGO_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

const EXTENSION_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

export async function ensureMultiAgentStore(): Promise<{ multiAgentLogosDir: string }> {
  const paths = getDataDir();
  if (!fsSync.existsSync(paths.multiAgentDir)) {
    await fs.mkdir(paths.multiAgentDir, { recursive: true });
  }
  if (!fsSync.existsSync(paths.multiAgentLogosDir)) {
    await fs.mkdir(paths.multiAgentLogosDir, { recursive: true });
  }
  return { multiAgentLogosDir: paths.multiAgentLogosDir };
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
}

function normalizeTools(tools?: string[]): string[] {
  if (!Array.isArray(tools)) return [];
  const seen = new Set<string>();
  for (const raw of tools) {
    const name = String(raw || '').trim();
    if (name) seen.add(name);
  }
  return Array.from(seen);
}

function parseLogoDataUrl(dataUrl: string): { buffer: Buffer; ext: string } {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(dataUrl.trim());
  if (!match) {
    throw new Error('Invalid logo image. Upload a PNG, JPEG, WEBP, GIF, or SVG file.');
  }
  const mime = match[1].toLowerCase();
  const ext = LOGO_EXTENSIONS[mime];
  if (!ext) {
    throw new Error('Unsupported logo format. Use PNG, JPEG, WEBP, GIF, or SVG.');
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) throw new Error('The uploaded logo file is empty.');
  if (buffer.length > MAX_LOGO_BYTES) {
    throw new Error('Logo file is too large. Maximum size is 4 MB.');
  }
  return { buffer, ext };
}

async function removeFile(filePath?: string | null): Promise<void> {
  if (!filePath) return;
  try {
    if (fsSync.existsSync(filePath)) await fs.unlink(filePath);
  } catch {
    // ignore
  }
}

async function saveLogo(
  dataUrl: string,
  agentId: string,
  previousFile?: string | null
): Promise<{ logo: string; logoFile: string }> {
  const { multiAgentLogosDir } = await ensureMultiAgentStore();
  const { buffer, ext } = parseLogoDataUrl(dataUrl);
  const filePath = path.join(multiAgentLogosDir, `${agentId}.${ext}`);
  await fs.writeFile(filePath, buffer);
  if (previousFile && previousFile !== filePath) await removeFile(previousFile);
  const logo = `/api/multi-agent/members/${encodeURIComponent(agentId)}/logo?v=${Date.now()}`;
  return { logo, logoFile: filePath };
}

function parseTools(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function toAgentView(row: AgentTeamMemberRow): TeamAgentView {
  return {
    id: row.id,
    team_id: row.team_id,
    role: row.role === 'leader' ? 'leader' : 'member',
    name: row.name,
    description: row.description,
    system_prompt: row.system_prompt,
    tools: parseTools(row.tools),
    logo: row.logo || DEFAULT_TEAM_LOGO,
    position: row.position,
    status: (row.status as TeamAgentView['status']) || 'idle',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toTeamView(row: AgentTeamRow, members: AgentTeamMemberRow[]): TeamView {
  const views = members.map(toAgentView);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    logo: row.logo || DEFAULT_TEAM_LOGO,
    agent_to_agent: Boolean(row.agent_to_agent),
    is_active: Boolean(row.is_active),
    leader: views.find((v) => v.role === 'leader') || null,
    members: views.filter((v) => v.role === 'member'),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ==================== Team settings ====================

/** Global agent-to-agent master switch (Settings → Multi-Agent). Off by default. */
export function isAgentToAgentEnabledGlobally(): boolean {
  return db.getSetting(AGENT_TO_AGENT_SETTING, '0') === '1';
}

export function setAgentToAgentEnabledGlobally(enabled: boolean): boolean {
  db.setSetting(AGENT_TO_AGENT_SETTING, enabled ? '1' : '0');
  return enabled;
}

/** Agent-to-agent is allowed only when both the global switch and the team opt-in are on. */
export function isAgentToAgentEnabledForTeam(teamId: string): boolean {
  if (!isAgentToAgentEnabledGlobally()) return false;
  const team = db.getAgentTeam(teamId);
  return Boolean(team?.agent_to_agent);
}

// ==================== Teams ====================

export function listTeams(): TeamView[] {
  return db.listAgentTeams().map((team) =>
    toTeamView(team, db.listAgentTeamMembers(team.id))
  );
}

export function getTeam(teamId: string): TeamView | null {
  const row = db.getAgentTeam(teamId);
  if (!row) return null;
  return toTeamView(row, db.listAgentTeamMembers(teamId));
}

export function getActiveTeam(): TeamView | null {
  const active = db.listAgentTeams().find((t) => Boolean(t.is_active));
  if (!active) return null;
  return getTeam(active.id);
}

export function setActiveTeam(teamId: string | null): void {
  db.setActiveAgentTeam(teamId);
}

export async function createTeam(params: {
  name: string;
  description?: string;
  logoDataUrl?: string;
  agentToAgent?: boolean;
}): Promise<TeamView> {
  const name = params.name.trim();
  if (!name) throw new Error('Team name is required.');
  if (name.length > 100) throw new Error('Team name must be 100 characters or fewer.');

  const now = Date.now();
  const id = `team_${slugify(name) || 'team'}_${now}`;

  let logo = DEFAULT_TEAM_LOGO;
  let logoFile: string | undefined;
  if (params.logoDataUrl) {
    const saved = await saveLogo(params.logoDataUrl, id);
    logo = saved.logo;
    logoFile = saved.logoFile;
  }

  db.upsertAgentTeam({
    id,
    name,
    description: String(params.description || '').trim(),
    logo,
    logo_file: logoFile ?? null,
    agent_to_agent: params.agentToAgent ? 1 : 0,
    is_active: 0,
    created_at: now,
    updated_at: now,
  });

  return getTeam(id)!;
}

export async function updateTeam(
  teamId: string,
  patch: {
    name?: string;
    description?: string;
    logoDataUrl?: string;
    useDefaultLogo?: boolean;
    agentToAgent?: boolean;
  }
): Promise<TeamView> {
  const existing = db.getAgentTeam(teamId);
  if (!existing) throw new Error('Team not found.');

  const name = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!name) throw new Error('Team name is required.');

  let logo = existing.logo;
  let logoFile = existing.logo_file ?? null;

  if (patch.logoDataUrl) {
    const saved = await saveLogo(patch.logoDataUrl, teamId, logoFile);
    logo = saved.logo;
    logoFile = saved.logoFile;
  } else if (patch.useDefaultLogo) {
    await removeFile(logoFile);
    logo = DEFAULT_TEAM_LOGO;
    logoFile = null;
  }

  db.upsertAgentTeam({
    ...existing,
    name,
    description:
      patch.description !== undefined
        ? String(patch.description).trim()
        : existing.description,
    logo,
    logo_file: logoFile,
    agent_to_agent:
      patch.agentToAgent !== undefined
        ? patch.agentToAgent
          ? 1
          : 0
        : existing.agent_to_agent,
    updated_at: Date.now(),
  });

  return getTeam(teamId)!;
}

export async function deleteTeam(teamId: string): Promise<boolean> {
  const existing = db.getAgentTeam(teamId);
  if (!existing) return false;
  const members = db.listAgentTeamMembers(teamId);
  for (const m of members) await removeFile(m.logo_file);
  await removeFile(existing.logo_file);
  db.deleteAgentTeam(teamId);
  return true;
}

// ==================== Team members (leader + members) ====================

export async function createTeamAgent(
  teamId: string,
  role: 'leader' | 'member',
  input: TeamAgentInput
): Promise<TeamAgentView> {
  const team = db.getAgentTeam(teamId);
  if (!team) throw new Error('Team not found.');

  const name = input.name.trim();
  if (!name) throw new Error('Agent name is required.');
  if (name.length > 80) throw new Error('Agent name must be 80 characters or fewer.');
  const systemPrompt = String(input.system_prompt || '').trim();
  if (!systemPrompt) throw new Error('System prompt is required.');

  // A team has exactly one leader.
  if (role === 'leader') {
    const existingLeader = db
      .listAgentTeamMembers(teamId)
      .find((m) => m.role === 'leader');
    if (existingLeader) {
      throw new Error('This team already has a leader. Update the existing leader instead.');
    }
  }

  const now = Date.now();
  const id = `${role}_${slugify(name) || 'agent'}_${now}_${Math.random()
    .toString(36)
    .slice(2, 6)}`;

  let logo = DEFAULT_TEAM_LOGO;
  let logoFile: string | null = null;
  if (input.logo_data_url) {
    const saved = await saveLogo(input.logo_data_url, id);
    logo = saved.logo;
    logoFile = saved.logoFile;
  }

  const existingMembers = db.listAgentTeamMembers(teamId);
  const position =
    role === 'leader'
      ? 0
      : existingMembers.filter((m) => m.role === 'member').length + 1;

  db.upsertAgentTeamMember({
    id,
    team_id: teamId,
    role,
    name,
    description: String(input.description || '').trim(),
    system_prompt: systemPrompt,
    tools: JSON.stringify(normalizeTools(input.tools)),
    logo,
    logo_file: logoFile,
    position,
    status: 'idle',
    created_at: now,
    updated_at: now,
  });

  db.upsertAgentTeam({ ...team, updated_at: now });

  return toAgentView(db.getAgentTeamMember(id)!);
}

export async function updateTeamAgent(
  agentId: string,
  patch: {
    name?: string;
    description?: string;
    system_prompt?: string;
    tools?: string[];
    logo_data_url?: string;
    useDefaultLogo?: boolean;
  }
): Promise<TeamAgentView> {
  const existing = db.getAgentTeamMember(agentId);
  if (!existing) throw new Error('Team agent not found.');

  if (patch.name !== undefined && !patch.name.trim()) {
    throw new Error('Agent name is required.');
  }
  if (patch.system_prompt !== undefined && !patch.system_prompt.trim()) {
    throw new Error('System prompt is required.');
  }

  let logo = existing.logo;
  let logoFile = existing.logo_file ?? null;
  if (patch.logo_data_url) {
    const saved = await saveLogo(patch.logo_data_url, agentId, logoFile);
    logo = saved.logo;
    logoFile = saved.logoFile;
  } else if (patch.useDefaultLogo) {
    await removeFile(logoFile);
    logo = DEFAULT_TEAM_LOGO;
    logoFile = null;
  }

  db.upsertAgentTeamMember({
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    description:
      patch.description !== undefined
        ? String(patch.description).trim()
        : existing.description,
    system_prompt:
      patch.system_prompt !== undefined
        ? patch.system_prompt.trim()
        : existing.system_prompt,
    tools:
      patch.tools !== undefined
        ? JSON.stringify(normalizeTools(patch.tools))
        : existing.tools,
    logo,
    logo_file: logoFile,
    updated_at: Date.now(),
  });

  return toAgentView(db.getAgentTeamMember(agentId)!);
}

export async function deleteTeamAgent(agentId: string): Promise<boolean> {
  const existing = db.getAgentTeamMember(agentId);
  if (!existing) return false;
  if (existing.role === 'leader') {
    throw new Error('The team leader cannot be deleted. Delete the team instead.');
  }
  await removeFile(existing.logo_file);
  db.deleteAgentTeamMember(agentId);
  return true;
}

export function setTeamAgentStatus(
  agentId: string,
  status: TeamAgentView['status']
): void {
  db.setAgentTeamMemberStatus(agentId, status);
}

export function parseMemberTools(raw?: string | null): string[] {
  return parseTools(raw);
}

export async function getTeamAgentLogo(
  agentId: string
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const agent = db.getAgentTeamMember(agentId);
  if (!agent || !agent.logo_file) return null;
  try {
    if (!fsSync.existsSync(agent.logo_file)) return null;
    const buffer = await fs.readFile(agent.logo_file);
    const ext = path.extname(agent.logo_file).replace('.', '').toLowerCase();
    return { buffer, contentType: EXTENSION_MIME[ext] || 'application/octet-stream' };
  } catch {
    return null;
  }
}