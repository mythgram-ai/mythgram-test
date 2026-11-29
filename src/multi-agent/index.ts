import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../datadir/index.js';
import {
  db,
  MultiAgentMemberRow,
  MultiAgentTeamRow,
  MultiAgentThreadRow,
} from '../db/index.js';

export const DEFAULT_MULTI_AGENT_LOGO = '/multi-agent-logo.svg';

const MULTI_AGENT_SETTINGS_KEY = 'multi_agent_settings';
const MAX_LOGO_BYTES = 4 * 1024 * 1024;
const MAX_NAME_LENGTH = 80;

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

export interface MultiAgentSettings {
  /**
   * Agent-to-agent messaging. Off by default. When enabled, team members may message
   * each other directly with `send_message_to_team`, not just the leader.
   */
  agentToAgent: boolean;
}

export const DEFAULT_MULTI_AGENT_SETTINGS: MultiAgentSettings = {
  agentToAgent: false,
};

export interface MultiAgentMemberDefinition {
  id: string;
  team_id: string;
  name: string;
  description: string;
  system_prompt: string;
  logo: string;
  logo_file?: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface MultiAgentTeamDefinition {
  id: string;
  name: string;
  description: string;
  leader_name: string;
  leader_description: string;
  leader_system_prompt: string;
  leader_id: string;
  leader_logo: string;
  leader_logo_file?: string | null;
  members: MultiAgentMemberDefinition[];
  created_at: number;
  updated_at: number;
}

/** The leader is a first-class agent whose stable ID is derived from the team. */
export function leaderAgentId(teamId: string): string {
  return `${teamId}::leader`;
}

// ==================== SETTINGS ====================

export function getMultiAgentSettings(): MultiAgentSettings {
  const raw = db.getSetting(MULTI_AGENT_SETTINGS_KEY, '');
  if (!raw) return { ...DEFAULT_MULTI_AGENT_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    return {
      agentToAgent:
        typeof parsed?.agentToAgent === 'boolean'
          ? parsed.agentToAgent
          : DEFAULT_MULTI_AGENT_SETTINGS.agentToAgent,
    };
  } catch {
    return { ...DEFAULT_MULTI_AGENT_SETTINGS };
  }
}

export function updateMultiAgentSettings(
  patch: Partial<MultiAgentSettings> | Record<string, any>
): MultiAgentSettings {
  const current = getMultiAgentSettings();
  const next: MultiAgentSettings = {
    agentToAgent:
      typeof patch?.agentToAgent === 'boolean'
        ? patch.agentToAgent
        : current.agentToAgent,
  };
  db.setSetting(MULTI_AGENT_SETTINGS_KEY, JSON.stringify(next));
  return next;
}

// ==================== STORE PATHS ====================

export async function ensureMultiAgentStore(): Promise<{
  multiAgentDir: string;
  multiAgentJsonPath: string;
  multiAgentLogosDir: string;
}> {
  const paths = getDataDir();
  if (!fsSync.existsSync(paths.multiAgentDir)) {
    await fs.mkdir(paths.multiAgentDir, { recursive: true });
  }
  if (!fsSync.existsSync(paths.multiAgentLogosDir)) {
    await fs.mkdir(paths.multiAgentLogosDir, { recursive: true });
  }
  if (!fsSync.existsSync(paths.multiAgentJsonPath)) {
    await fs.writeFile(paths.multiAgentJsonPath, '[]\n', 'utf-8');
  }
  return {
    multiAgentDir: paths.multiAgentDir,
    multiAgentJsonPath: paths.multiAgentJsonPath,
    multiAgentLogosDir: paths.multiAgentLogosDir,
  };
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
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

async function removeLogoFile(filePath?: string | null): Promise<void> {
  if (!filePath) return;
  try {
    if (fsSync.existsSync(filePath)) await fs.unlink(filePath);
  } catch {
    // ignore
  }
}

function memberLogoUrl(memberId: string, updatedAt: number): string {
  return `/api/multi-agent/${encodeURIComponent(memberId)}/logo?v=${updatedAt}`;
}

function leaderLogoUrl(teamId: string, updatedAt: number): string {
  return `/api/multi-agent/teams/${encodeURIComponent(teamId)}/leader-logo?v=${updatedAt}`;
}

// ==================== VIEWS ====================

function viewMember(row: MultiAgentMemberRow): MultiAgentMemberDefinition {
  return {
    id: row.id,
    team_id: row.team_id,
    name: row.name,
    description: row.description,
    system_prompt: row.system_prompt,
    logo: row.logo ? memberLogoUrl(row.id, row.updated_at) : DEFAULT_MULTI_AGENT_LOGO,
    logo_file: row.logo,
    sort_order: row.sort_order,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function viewTeam(row: MultiAgentTeamRow): MultiAgentTeamDefinition {
  const members = db.listMultiAgentMembers(row.id).map(viewMember);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    leader_name: row.leader_name,
    leader_description: row.leader_description,
    leader_system_prompt: row.leader_system_prompt,
    leader_id: leaderAgentId(row.id),
    leader_logo: row.leader_logo
      ? leaderLogoUrl(row.id, row.updated_at)
      : DEFAULT_MULTI_AGENT_LOGO,
    leader_logo_file: row.leader_logo,
    members,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ==================== TEAM CRUD ====================

export async function listMultiAgentTeams(): Promise<MultiAgentTeamDefinition[]> {
  await ensureMultiAgentStore();
  return db.listMultiAgentTeams().map(viewTeam);
}

export async function getMultiAgentTeam(
  teamId: string
): Promise<MultiAgentTeamDefinition | null> {
  const row = db.getMultiAgentTeam(teamId);
  return row ? viewTeam(row) : null;
}

/** Makes sure every agent (leader + members) owns exactly one chat thread. */
export function ensureMultiAgentThreads(teamId: string): MultiAgentThreadRow[] {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return [];
  const now = Date.now();

  const ensure = (
    agentId: string,
    role: 'leader' | 'member',
    name: string
  ): MultiAgentThreadRow => {
    const existing = db.getMultiAgentThreadByAgent(teamId, agentId);
    if (existing) {
      if (existing.agent_name !== name) {
        const updated = { ...existing, agent_name: name, updated_at: now };
        db.upsertMultiAgentThread(updated);
        return updated;
      }
      return existing;
    }
    return db.upsertMultiAgentThread({
      id: `mathread_${teamId}_${role}_${Math.random().toString(36).slice(2, 10)}`,
      team_id: teamId,
      agent_id: agentId,
      agent_role: role,
      agent_name: name,
      status: 'idle',
      context_tokens: 0,
      created_at: now,
      updated_at: now,
    });
  };

  ensure(leaderAgentId(team.id), 'leader', team.leader_name);
  for (const member of db.listMultiAgentMembers(team.id)) {
    ensure(member.id, 'member', member.name);
  }

  return db.listMultiAgentThreads(teamId);
}

export interface MultiAgentMemberInput {
  id?: string;
  name: string;
  description?: string;
  systemPrompt?: string;
  logoDataUrl?: string;
  useDefaultLogo?: boolean;
}

export interface MultiAgentTeamInput {
  id?: string;
  name: string;
  description?: string;
  leaderName: string;
  leaderDescription?: string;
  leaderSystemPrompt: string;
  leaderLogoDataUrl?: string;
  useDefaultLeaderLogo?: boolean;
  members?: MultiAgentMemberInput[];
}

function requireText(value: unknown, label: string, max = 4000): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error(`${label} is required.`);
  if (text.length > max) {
    throw new Error(`${label} must be ${max} characters or fewer.`);
  }
  return text;
}

async function saveMemberLogo(
  memberId: string,
  logoDataUrl: string | undefined,
  previous: string | null | undefined
): Promise<string | null> {
  const { multiAgentLogosDir } = await ensureMultiAgentStore();
  if (!logoDataUrl) return previous ?? null;
  const { buffer, ext } = parseLogoDataUrl(logoDataUrl);
  const fileName = `${memberId.replace(/[^a-zA-Z0-9_-]+/g, '_')}.${ext}`;
  const filePath = path.join(multiAgentLogosDir, fileName);
  await fs.writeFile(filePath, buffer);
  if (previous && previous !== filePath) await removeLogoFile(previous);
  return filePath;
}

async function saveLeaderLogo(
  teamId: string,
  logoDataUrl: string | undefined,
  previous: string | null | undefined
): Promise<string | null> {
  const { multiAgentLogosDir } = await ensureMultiAgentStore();
  if (!logoDataUrl) return previous ?? null;
  const { buffer, ext } = parseLogoDataUrl(logoDataUrl);
  const fileName = `leader_${teamId.replace(/[^a-zA-Z0-9_-]+/g, '_')}.${ext}`;
  const filePath = path.join(multiAgentLogosDir, fileName);
  await fs.writeFile(filePath, buffer);
  if (previous && previous !== filePath) await removeLogoFile(previous);
  return filePath;
}

/**
 * Creates or updates a multi-agent team, its leader, and any provided members.
 * Members are matched by `id` (update) or created when no id / unknown id is passed.
 * Members omitted from the payload are kept, so partial edits never delete agents.
 */
export async function saveMultiAgentTeam(
  input: MultiAgentTeamInput
): Promise<MultiAgentTeamDefinition> {
  await ensureMultiAgentStore();

  const name = requireText(input.name, 'Team name', MAX_NAME_LENGTH);
  const leaderName = requireText(input.leaderName, 'Team leader name', MAX_NAME_LENGTH);
  const leaderSystemPrompt = requireText(
    input.leaderSystemPrompt,
    'Team leader system prompt',
    200_000
  );

  const now = Date.now();
  const existing = input.id ? db.getMultiAgentTeam(input.id) : null;
  const teamId = existing?.id || `mateam_${slugify(name) || 'team'}_${now}`;

  let leaderLogo = existing?.leader_logo ?? null;
  if (input.leaderLogoDataUrl) {
    leaderLogo = await saveLeaderLogo(teamId, input.leaderLogoDataUrl, leaderLogo);
  } else if (input.useDefaultLeaderLogo) {
    await removeLogoFile(existing?.leader_logo);
    leaderLogo = null;
  }

  const teamRow: MultiAgentTeamRow = {
    id: teamId,
    name,
    description: String(input.description || '').trim(),
    leader_name: leaderName,
    leader_description: String(input.leaderDescription || '').trim(),
    leader_system_prompt: leaderSystemPrompt,
    leader_logo: leaderLogo,
    created_at: existing?.created_at || now,
    updated_at: now,
  };
  db.upsertMultiAgentTeam(teamRow);

  if (Array.isArray(input.members)) {
    const existingMembers = db.listMultiAgentMembers(teamId);
    let order = existingMembers.length;
    for (const memberInput of input.members) {
      const memberName = requireText(memberInput.name, 'Team member name', MAX_NAME_LENGTH);
      const memberSystemPrompt = requireText(
        memberInput.systemPrompt,
        `Team member "${memberName}" system prompt`,
        200_000
      );
      const current =
        (memberInput.id ? db.getMultiAgentMember(memberInput.id) : null) ||
        existingMembers.find(
          (m) => m.name.toLowerCase() === memberName.toLowerCase()
        ) ||
        null;

      const memberId =
        current?.id || `mamember_${slugify(memberName) || 'member'}_${now}_${order}`;

      let logoFile = current?.logo ?? null;
      if (memberInput.logoDataUrl) {
        logoFile = await saveMemberLogo(memberId, memberInput.logoDataUrl, logoFile);
      } else if (memberInput.useDefaultLogo) {
        await removeLogoFile(current?.logo);
        logoFile = null;
      }

      db.upsertMultiAgentMember({
        id: memberId,
        team_id: teamId,
        name: memberName,
        description: String(memberInput.description || '').trim(),
        system_prompt: memberSystemPrompt,
        logo: logoFile,
        sort_order: current?.sort_order ?? order,
        created_at: current?.created_at || now,
        updated_at: now,
      });
      order++;
    }
  }

  ensureMultiAgentThreads(teamId);
  const row = db.getMultiAgentTeam(teamId)!;
  return viewTeam(row);
}

export async function deleteMultiAgentTeam(teamId: string): Promise<{
  deleted: boolean;
  reason?: string;
}> {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return { deleted: false, reason: 'Team not found.' };

  for (const member of db.listMultiAgentMembers(teamId)) {
    await removeLogoFile(member.logo);
  }
  await removeLogoFile(team.leader_logo);

  // Abort any live runs for this team before removing its rows.
  const { abortAllTeamAgents } = await import('./leader-agent.js');
  abortAllTeamAgents(teamId);

  db.deleteMultiAgentTeam(teamId);
  return { deleted: true };
}

export async function deleteMultiAgentMember(
  teamId: string,
  memberId: string
): Promise<{ deleted: boolean; reason?: string }> {
  const member = db.getMultiAgentMember(memberId);
  if (!member || member.team_id !== teamId) {
    return { deleted: false, reason: 'Team member not found.' };
  }
  await removeLogoFile(member.logo);
  db.deleteMultiAgentMember(memberId);
  return { deleted: true };
}

export async function getMultiAgentLogo(
  kind: 'member' | 'leader',
  id: string
): Promise<{ buffer: Buffer; contentType: string } | null> {
  let filePath: string | null | undefined;
  if (kind === 'member') {
    filePath = db.getMultiAgentMember(id)?.logo;
  } else {
    filePath = db.getMultiAgentTeam(id)?.leader_logo;
  }
  if (!filePath) return null;
  try {
    if (!fsSync.existsSync(filePath)) return null;
    const buffer = await fs.readFile(filePath);
    const ext = path.extname(filePath).replace('.', '').toLowerCase();
    return { buffer, contentType: EXTENSION_MIME[ext] || 'application/octet-stream' };
  } catch {
    return null;
  }
}

/** Builds the roster the leader/member tools expose (never leaks system prompts). */
export function buildTeamRoster(teamId: string): {
  team: MultiAgentTeamRow | null;
  leader: { agent_id: string; name: string; role: 'leader'; description: string } | null;
  members: {
    agent_id: string;
    name: string;
    role: 'member';
    description: string;
  }[];
} {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return { team: null, leader: null, members: [] };
  return {
    team,
    leader: {
      agent_id: leaderAgentId(team.id),
      name: team.leader_name,
      role: 'leader',
      description: team.leader_description,
    },
    members: db.listMultiAgentMembers(teamId).map((m) => ({
      agent_id: m.id,
      name: m.name,
      role: 'member' as const,
      description: m.description,
    })),
  };
}