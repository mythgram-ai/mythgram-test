import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../datadir/index.js';
import { db, MultiAgentTeamRow } from '../db/index.js';

export const MULTI_AGENT_ORIGIN_PREFIX = 'multi-agent:';
export const DEFAULT_MULTI_AGENT_LOGO = '/logo.svg';
export const MAX_MULTI_AGENT_LOGO_BYTES = 4 * 1024 * 1024;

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

export interface MultiAgentPersona {
  /** Stable persona id (used as the participant stream key). */
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  /** Public URL served by the API (null = default logo). */
  logo: string | null;
  /** Absolute path of the uploaded logo file. */
  logo_file: string | null;
  /** Empty means every tool of the main runtime is available. */
  tools: string[];
  created_at: number;
  updated_at: number;
}

export type MultiAgentContextMode = '' | 'compact' | 'sliding' | 'off';

export interface MultiAgentTeam {
  id: string;
  name: string;
  description: string;
  logo: string | null;
  logo_file: string | null;
  leader: MultiAgentPersona;
  members: MultiAgentPersona[];
  /**
   * Context management method for this team. Empty (default) follows the
   * user's currently selected context method in Settings → Context.
   */
  context_mode: MultiAgentContextMode;
  is_active: boolean;
  created_at: number;
  updated_at: number;
}

export async function ensureMultiAgentStore(): Promise<{
  multiAgentDir: string;
  multiAgentLogosDir: string;
  multiAgentOutputsDir: string;
}> {
  const paths = getDataDir();
  for (const dir of [paths.multiAgentDir, paths.multiAgentLogosDir, paths.multiAgentOutputsDir]) {
    if (!fsSync.existsSync(dir)) {
      await fs.mkdir(dir, { recursive: true });
    }
  }
  return {
    multiAgentDir: paths.multiAgentDir,
    multiAgentLogosDir: paths.multiAgentLogosDir,
    multiAgentOutputsDir: paths.multiAgentOutputsDir,
  };
}

export function slugifyMultiAgentName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 40);
}

function teamLogoUrl(teamId: string, version: number): string {
  return `/api/multi-agent/teams/${encodeURIComponent(teamId)}/logo?v=${version}`;
}

function personaLogoUrl(teamId: string, personaId: string, version: number): string {
  return `/api/multi-agent/teams/${encodeURIComponent(
    teamId
  )}/personas/${encodeURIComponent(personaId)}/logo?v=${version}`;
}

function normalizeTools(tools?: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  const seen = new Set<string>();
  for (const raw of tools) {
    const name = String(raw || '').trim();
    if (name) seen.add(name);
  }
  return Array.from(seen);
}

function normalizePersona(
  raw: any,
  teamId: string,
  fallbackId: string
): MultiAgentPersona | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim();
  if (!name) return null;
  const id = String(raw.id || fallbackId);
  const updatedAt = Number(raw.updated_at) || Date.now();
  const logoFile = typeof raw.logo_file === 'string' && raw.logo_file ? raw.logo_file : null;
  return {
    id,
    name,
    description: String(raw.description || ''),
    system_prompt: String(raw.system_prompt || ''),
    logo: logoFile
      ? personaLogoUrl(teamId, id, updatedAt)
      : typeof raw.logo === 'string' && raw.logo
      ? raw.logo
      : null,
    logo_file: logoFile,
    tools: normalizeTools(raw.tools),
    created_at: Number(raw.created_at) || updatedAt,
    updated_at: updatedAt,
  };
}

function rowToTeam(row: MultiAgentTeamRow): MultiAgentTeam | null {
  let leaderRaw: any = null;
  let membersRaw: any = [];
  try {
    leaderRaw = JSON.parse(row.leader_json || '{}');
  } catch {
    leaderRaw = null;
  }
  try {
    const parsed = JSON.parse(row.members_json || '[]');
    membersRaw = Array.isArray(parsed) ? parsed : [];
  } catch {
    membersRaw = [];
  }
  const leader = normalizePersona(leaderRaw, row.id, `${row.id}_leader`);
  if (!leader) return null;
  const members = membersRaw
    .map((item: any, index: number) =>
      normalizePersona(item, row.id, `${row.id}_member_${index}`)
    )
    .filter((item: MultiAgentPersona | null): item is MultiAgentPersona => item !== null);
  const contextMode = ['compact', 'sliding', 'off'].includes(row.context_mode)
    ? (row.context_mode as MultiAgentContextMode)
    : '';
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    logo:
      row.logo_file && row.logo
        ? teamLogoUrl(row.id, row.updated_at)
        : row.logo || null,
    logo_file: row.logo_file,
    leader,
    members,
    context_mode: contextMode,
    is_active: Boolean(row.is_active),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function teamToRow(team: MultiAgentTeam): MultiAgentTeamRow {
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    logo: team.logo,
    logo_file: team.logo_file,
    leader_json: JSON.stringify(team.leader),
    members_json: JSON.stringify(team.members),
    context_mode: team.context_mode,
    is_active: team.is_active ? 1 : 0,
    created_at: team.created_at,
    updated_at: team.updated_at,
  };
}

export async function listMultiAgentTeams(): Promise<MultiAgentTeam[]> {
  await ensureMultiAgentStore();
  return db
    .listMultiAgentTeams()
    .map(rowToTeam)
    .filter((team): team is MultiAgentTeam => team !== null);
}

export async function getMultiAgentTeam(id: string): Promise<MultiAgentTeam | null> {
  if (!id) return null;
  await ensureMultiAgentStore();
  const row = db.getMultiAgentTeam(id);
  return row ? rowToTeam(row) : null;
}

export async function getMultiAgentTeamByName(name: string): Promise<MultiAgentTeam | null> {
  const clean = name.trim().toLowerCase();
  if (!clean) return null;
  const teams = await listMultiAgentTeams();
  return teams.find((t) => t.name.toLowerCase() === clean) || null;
}

export function getActiveMultiAgentTeamId(): string {
  return db.getActiveMultiAgentTeamId();
}

export async function getActiveMultiAgentTeam(): Promise<MultiAgentTeam | null> {
  const id = getActiveMultiAgentTeamId();
  return id ? getMultiAgentTeam(id) : null;
}

export async function setActiveMultiAgentTeam(idOrNull: string | null): Promise<string | null> {
  if (!idOrNull) {
    db.setActiveMultiAgentTeam(null);
    return null;
  }
  const team = await getMultiAgentTeam(idOrNull);
  if (!team) throw new Error('Multi-agent team not found.');
  db.setActiveMultiAgentTeam(team.id);
  return team.id;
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
  if (buffer.length > MAX_MULTI_AGENT_LOGO_BYTES) {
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

async function saveLogo(
  logosDir: string,
  baseName: string,
  logoDataUrl: string
): Promise<{ file: string; ext: string }> {
  const { buffer, ext } = parseLogoDataUrl(logoDataUrl);
  const fileName = `${baseName}.${ext}`;
  const filePath = path.join(logosDir, fileName);
  await fs.writeFile(filePath, buffer);
  return { file: filePath, ext };
}

export interface PersonaInput {
  id?: string;
  name: string;
  description?: string;
  systemPrompt: string;
  logoDataUrl?: string;
  removeLogo?: boolean;
  tools?: string[];
}

export interface TeamInput {
  id?: string;
  name: string;
  description?: string;
  logoDataUrl?: string;
  removeLogo?: boolean;
  leader: PersonaInput;
  members: PersonaInput[];
  contextMode?: MultiAgentContextMode;
}

function normalizePersonaInput(
  input: PersonaInput,
  teamId: string,
  fallbackId: string,
  now: number,
  existing?: MultiAgentPersona
): MultiAgentPersona {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Every team leader and member needs a name.');
  if (name.length > 80) throw new Error('Names must be 80 characters or fewer.');
  return {
    id: existing?.id || input.id || fallbackId,
    name,
    description: String(input.description || '').trim(),
    system_prompt: String(input.systemPrompt || '').trim(),
    logo: existing?.logo ?? null,
    logo_file: existing?.logo_file ?? null,
    tools: normalizeTools(input.tools),
    created_at: existing?.created_at || now,
    updated_at: now,
  };
}

/**
 * Creates or updates a multi-agent team. Every persona (leader + unlimited members)
 * lives in SQLite and can carry its own uploaded logo.
 */
export async function createOrUpdateMultiAgentTeam(input: TeamInput): Promise<MultiAgentTeam> {
  const { multiAgentLogosDir } = await ensureMultiAgentStore();
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Team name is required.');
  if (name.length > 80) throw new Error('Team name must be 80 characters or fewer.');
  if (!input.leader || !String(input.leader.name || '').trim()) {
    throw new Error('Team leader name is required.');
  }
  if (!String(input.leader.systemPrompt || '').trim()) {
    throw new Error('Team leader system prompt is required.');
  }

  const teams = await listMultiAgentTeams();
  const existing = input.id
    ? teams.find((t) => t.id === input.id) || null
    : teams.find((t) => t.name.toLowerCase() === name.toLowerCase()) || null;

  const now = Date.now();
  const teamId =
    existing?.id ||
    `mateam_${slugifyMultiAgentName(name) || 'team'}_${now.toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 6)}`;

  const leader = normalizePersonaInput(
    input.leader,
    teamId,
    `${teamId}_leader`,
    now,
    existing?.leader
  );
  if (input.leader.logoDataUrl) {
    const saved = await saveLogo(multiAgentLogosDir, `${teamId}__${leader.id}`, input.leader.logoDataUrl);
    if (leader.logo_file && leader.logo_file !== saved.file) {
      await removeLogoFile(leader.logo_file);
    }
    leader.logo_file = saved.file;
    leader.logo = personaLogoUrl(teamId, leader.id, now);
  } else if (input.leader.removeLogo) {
    await removeLogoFile(leader.logo_file);
    leader.logo_file = null;
    leader.logo = null;
  }

  const nextMembers: MultiAgentPersona[] = [];
  const usedIds = new Set<string>();
  for (let index = 0; index < (input.members || []).length; index++) {
    const memberInput = input.members[index];
    if (!memberInput || !String(memberInput.name || '').trim()) continue;
    const previous =
      (memberInput.id && existing?.members.find((m) => m.id === memberInput.id)) ||
      existing?.members.find(
        (m) => m.name.toLowerCase() === String(memberInput.name).trim().toLowerCase()
      );
    const member = normalizePersonaInput(
      memberInput,
      teamId,
      `${teamId}_member_${index}_${Math.random().toString(36).slice(2, 6)}`,
      now,
      previous
    );
    if (usedIds.has(member.id)) {
      member.id = `${teamId}_member_${index}_${Math.random().toString(36).slice(2, 6)}`;
    }
    usedIds.add(member.id);

    if (memberInput.logoDataUrl) {
      const saved = await saveLogo(
        multiAgentLogosDir,
        `${teamId}__${member.id}`,
        memberInput.logoDataUrl
      );
      if (member.logo_file && member.logo_file !== saved.file) {
        await removeLogoFile(member.logo_file);
      }
      member.logo_file = saved.file;
      member.logo = personaLogoUrl(teamId, member.id, now);
    } else if (memberInput.removeLogo) {
      await removeLogoFile(member.logo_file);
      member.logo_file = null;
      member.logo = null;
    }
    nextMembers.push(member);
  }

  // Remove logos of members that were deleted in this update.
  if (existing) {
    for (const oldMember of existing.members) {
      if (!nextMembers.some((m) => m.id === oldMember.id)) {
        await removeLogoFile(oldMember.logo_file);
      }
    }
  }

  let teamLogo = existing?.logo || null;
  let teamLogoFile = existing?.logo_file || null;
  if (input.logoDataUrl) {
    const saved = await saveLogo(multiAgentLogosDir, `${teamId}__team`, input.logoDataUrl);
    await removeLogoFile(teamLogoFile);
    teamLogoFile = saved.file;
    teamLogo = teamLogoUrl(teamId, now);
  } else if (input.removeLogo) {
    await removeLogoFile(teamLogoFile);
    teamLogoFile = null;
    teamLogo = null;
  }

  const previousMode = existing?.context_mode || '';
  const contextMode: MultiAgentContextMode =
    input.contextMode === undefined
      ? previousMode
      : (['compact', 'sliding', 'off'].includes(input.contextMode)
          ? input.contextMode
          : '') as MultiAgentContextMode;

  const team: MultiAgentTeam = {
    id: teamId,
    name,
    description: String(input.description || '').trim(),
    logo: teamLogo,
    logo_file: teamLogoFile,
    leader,
    members: nextMembers,
    context_mode: contextMode,
    is_active: existing?.is_active || false,
    created_at: existing?.created_at || now,
    updated_at: now,
  };

  db.upsertMultiAgentTeam(teamToRow(team));
  return team;
}

export async function deleteMultiAgentTeam(idOrName: string): Promise<{
  deleted: boolean;
  reason?: string;
}> {
  const team = await getMultiAgentTeam(idOrName).then(
    (found) => found || getMultiAgentTeamByName(idOrName)
  );
  if (!team) return { deleted: false, reason: 'Multi-agent team not found.' };

  await removeLogoFile(team.logo_file);
  for (const member of team.members) await removeLogoFile(member.logo_file);
  await removeLogoFile(team.leader.logo_file);

  if (getActiveMultiAgentTeamId() === team.id) {
    db.setActiveMultiAgentTeam(null);
  }
  db.deleteMultiAgentTeam(team.id);
  return { deleted: true };
}

async function readLogoFile(filePath?: string | null) {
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

export async function getMultiAgentTeamLogo(teamId: string) {
  const team = await getMultiAgentTeam(teamId);
  if (!team) return null;
  return readLogoFile(team.logo_file);
}

export async function getMultiAgentPersonaLogo(teamId: string, personaId: string) {
  const team = await getMultiAgentTeam(teamId);
  if (!team) return null;
  const persona =
    team.leader.id === personaId
      ? team.leader
      : team.members.find((m) => m.id === personaId) || null;
  if (!persona) return null;
  return readLogoFile(persona.logo_file);
}

// ==================== SESSION ↔ TEAM MAPPING ====================

export function multiAgentOrigin(teamId: string): string {
  return `${MULTI_AGENT_ORIGIN_PREFIX}${teamId}`;
}

export function teamIdFromOrigin(origin?: string | null): string | null {
  if (!origin || !origin.startsWith(MULTI_AGENT_ORIGIN_PREFIX)) return null;
  const id = origin.slice(MULTI_AGENT_ORIGIN_PREFIX.length).trim();
  return id || null;
}

/** Stream id used to store a member's own messages/context in SQLite. */
export function memberStreamId(sessionId: string, personaId: string): string {
  return `${sessionId}::${personaId}`;
}

export function isMemberStreamId(streamId: string): boolean {
  return streamId.includes('::');
}

/**
 * Multi-agent team chats never use the Memory Agent (only the context agent).
 * Guard every memory-agent entry point with this check.
 */
export function isMultiAgentSession(sessionId: string): boolean {
  const row = db.getMultiAgentSession(sessionId);
  if (row) return true;
  const session = db.getSession(sessionId);
  return Boolean(teamIdFromOrigin(session?.origin));
}

export function findTeamPersona(
  team: MultiAgentTeam,
  personaIdOrName: string
): { persona: MultiAgentPersona; isLeader: boolean } | null {
  const clean = personaIdOrName.trim().toLowerCase();
  if (!clean) return null;
  if (team.leader.id === personaIdOrName || team.leader.name.toLowerCase() === clean) {
    return { persona: team.leader, isLeader: true };
  }
  const member = team.members.find(
    (m) => m.id === personaIdOrName || m.name.toLowerCase() === clean
  );
  return member ? { persona: member, isLeader: false } : null;
}