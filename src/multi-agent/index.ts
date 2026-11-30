import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { db, MultiAgentChatRow, MultiAgentTeamRow } from '../db/index.js';
import { getDataDir } from '../datadir/index.js';
import { createNewSession, generate30DigitSessionId } from '../session/index.js';

export const MULTI_AGENT_LEADER_ID = 'leader';
export const ACTIVE_MULTI_AGENT_TEAM_SETTING = 'active_multi_agent_team_id';
const MAX_LOGO_BYTES = 4 * 1024 * 1024;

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

export interface MultiAgentLeader {
  name: string;
  description: string;
  system_prompt: string;
  logo: string;
  logo_file?: string;
}

export interface MultiAgentMember {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  logo: string;
  logo_file?: string;
  created_at: number;
  updated_at: number;
}

export interface MultiAgentTeam {
  id: string;
  name: string;
  description: string;
  logo: string;
  logo_file?: string;
  leader: MultiAgentLeader;
  members: MultiAgentMember[];
  is_active: boolean;
  created_at: number;
  updated_at: number;
}

export interface MultiAgentAgentView {
  agentId: string;
  name: string;
  description: string;
  system_prompt: string;
  logo: string;
  isLeader: boolean;
}

export interface MultiAgentTeamInput {
  id?: string;
  name: string;
  description?: string;
  logoDataUrl?: string;
  useDefaultLogo?: boolean;
  leader: {
    name: string;
    description?: string;
    systemPrompt: string;
    logoDataUrl?: string;
    useDefaultLogo?: boolean;
  };
  members?: Array<{
    id?: string;
    name: string;
    description?: string;
    systemPrompt: string;
    logoDataUrl?: string;
    useDefaultLogo?: boolean;
  }>;
}

export async function ensureMultiAgentStore(): Promise<{
  multiAgentsDir: string;
  multiAgentLogosDir: string;
}> {
  const paths = getDataDir();
  if (!fsSync.existsSync(paths.multiAgentsDir)) {
    await fs.mkdir(paths.multiAgentsDir, { recursive: true });
  }
  if (!fsSync.existsSync(paths.multiAgentLogosDir)) {
    await fs.mkdir(paths.multiAgentLogosDir, { recursive: true });
  }
  return {
    multiAgentsDir: paths.multiAgentsDir,
    multiAgentLogosDir: paths.multiAgentLogosDir,
  };
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 40);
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
  if (buffer.length === 0) {
    throw new Error('The uploaded logo file is empty.');
  }
  if (buffer.length > MAX_LOGO_BYTES) {
    throw new Error('Logo file is too large. Maximum size is 4 MB.');
  }
  return { buffer, ext };
}

async function removeLogoFile(filePath?: string): Promise<void> {
  if (!filePath) return;
  try {
    if (fsSync.existsSync(filePath)) {
      await fs.unlink(filePath);
    }
  } catch {
    // ignore
  }
}

async function saveLogo(
  teamId: string,
  agentKey: string,
  dataUrl: string
): Promise<{ logo: string; logo_file: string }> {
  const { multiAgentLogosDir } = await ensureMultiAgentStore();
  const { buffer, ext } = parseLogoDataUrl(dataUrl);
  const fileName = `${slugify(teamId) || 'team'}_${slugify(agentKey) || 'agent'}_${Date.now()}.${ext}`;
  const filePath = path.join(multiAgentLogosDir, fileName);
  await fs.writeFile(filePath, buffer);
  return {
    logo: `/api/multi-agent/teams/${encodeURIComponent(teamId)}/logo/${encodeURIComponent(agentKey)}`,
    logo_file: filePath,
  };
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function rowToTeam(row: MultiAgentTeamRow): MultiAgentTeam {
  const leader = parseJson<MultiAgentLeader | null>(row.leader_json, null);
  const members = parseJson<MultiAgentMember[]>(row.members_json, []);
  const activeId = db.getSetting(ACTIVE_MULTI_AGENT_TEAM_SETTING, '');
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    logo: row.logo,
    logo_file: row.logo_file || undefined,
    leader: leader || {
      name: 'Team Leader',
      description: '',
      system_prompt: '',
      logo: '',
    },
    members: Array.isArray(members) ? members : [],
    is_active: Boolean(activeId && activeId === row.id),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toPublicTeam(team: MultiAgentTeam): MultiAgentTeam {
  return {
    ...team,
    logo_file: undefined,
    leader: { ...team.leader, logo_file: undefined },
    members: team.members.map((m) => ({ ...m, logo_file: undefined })),
  };
}

export async function listMultiAgentTeams(): Promise<MultiAgentTeam[]> {
  return db.listMultiAgentTeams().map(rowToTeam);
}

export async function getMultiAgentTeam(id: string): Promise<MultiAgentTeam | null> {
  const row = db.getMultiAgentTeam(id);
  return row ? rowToTeam(row) : null;
}

export function getActiveMultiAgentTeamId(): string {
  return db.getSetting(ACTIVE_MULTI_AGENT_TEAM_SETTING, '').trim();
}

export async function setActiveMultiAgentTeam(idOrNull: string | null): Promise<string | null> {
  if (!idOrNull) {
    db.setSetting(ACTIVE_MULTI_AGENT_TEAM_SETTING, '');
    return null;
  }
  const team = await getMultiAgentTeam(idOrNull);
  if (!team) throw new Error('Multi-agent team not found.');
  db.setSetting(ACTIVE_MULTI_AGENT_TEAM_SETTING, team.id);
  return team.id;
}

export async function createOrUpdateMultiAgentTeam(
  input: MultiAgentTeamInput
): Promise<MultiAgentTeam> {
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Team name is required.');
  if (name.length > 80) throw new Error('Team name must be 80 characters or fewer.');

  const teamDescription = String(input.description || '').trim();
  if (!teamDescription) throw new Error('Team description is required.');

  const leaderName = String(input.leader?.name || '').trim();
  const leaderPrompt = String(input.leader?.systemPrompt || '').trim();
  const leaderDescription = String(input.leader?.description || '').trim();
  if (!leaderName) throw new Error('Team leader name is required.');
  if (!leaderDescription) throw new Error('Team leader description is required.');
  if (!leaderPrompt) throw new Error('Team leader system prompt is required.');

  const existingRow = input.id ? db.getMultiAgentTeam(input.id) : null;
  if (input.id && !existingRow) throw new Error('Multi-agent team not found.');

  const now = Date.now();
  const teamId = existingRow?.id || `mateam_${slugify(name) || 'team'}_${now}`;
  const existing = existingRow ? rowToTeam(existingRow) : null;

  let teamLogo = existing?.logo || '';
  let teamLogoFile = existing?.logo_file;
  if (input.logoDataUrl) {
    await removeLogoFile(teamLogoFile);
    const saved = await saveLogo(teamId, 'team', input.logoDataUrl);
    teamLogo = saved.logo;
    teamLogoFile = saved.logo_file;
  } else if (input.useDefaultLogo) {
    await removeLogoFile(teamLogoFile);
    teamLogo = '';
    teamLogoFile = undefined;
  }

  let leaderLogo = existing?.leader.logo || '';
  let leaderLogoFile = existing?.leader.logo_file;
  if (input.leader.logoDataUrl) {
    await removeLogoFile(leaderLogoFile);
    const saved = await saveLogo(teamId, MULTI_AGENT_LEADER_ID, input.leader.logoDataUrl);
    leaderLogo = saved.logo;
    leaderLogoFile = saved.logo_file;
  } else if (input.leader.useDefaultLogo) {
    await removeLogoFile(leaderLogoFile);
    leaderLogo = '';
    leaderLogoFile = undefined;
  }

  const leader: MultiAgentLeader = {
    name: leaderName,
    description: leaderDescription,
    system_prompt: leaderPrompt,
    logo: leaderLogo,
    logo_file: leaderLogoFile,
  };

  const existingMembersById = new Map((existing?.members || []).map((m) => [m.id, m]));
  const incomingMembers = Array.isArray(input.members) ? input.members : [];
  const members: MultiAgentMember[] = [];

  for (let idx = 0; idx < incomingMembers.length; idx++) {
    const raw = incomingMembers[idx];
    const memberName = String(raw.name || '').trim();
    const memberPrompt = String(raw.systemPrompt || '').trim();
    const memberDescription = String(raw.description || '').trim();
    if (!memberName) throw new Error(`Team member #${idx + 1} name is required.`);
    if (!memberDescription) {
      throw new Error(`Team member #${idx + 1} description is required.`);
    }
    if (!memberPrompt) {
      throw new Error(`Team member #${idx + 1} system prompt is required.`);
    }

    const existingMember = raw.id ? existingMembersById.get(raw.id) : undefined;
    const memberId =
      existingMember?.id || `mamem_${slugify(memberName) || 'member'}_${now}_${idx}`;

    let memberLogo = existingMember?.logo || '';
    let memberLogoFile = existingMember?.logo_file;
    if (raw.logoDataUrl) {
      await removeLogoFile(memberLogoFile);
      const saved = await saveLogo(teamId, memberId, raw.logoDataUrl);
      memberLogo = saved.logo;
      memberLogoFile = saved.logo_file;
    } else if (raw.useDefaultLogo) {
      await removeLogoFile(memberLogoFile);
      memberLogo = '';
      memberLogoFile = undefined;
    }

    members.push({
      id: memberId,
      name: memberName,
      description: memberDescription,
      system_prompt: memberPrompt,
      logo: memberLogo,
      logo_file: memberLogoFile,
      created_at: existingMember?.created_at || now,
      updated_at: now,
    });
  }

  // Delete logo files of members that were removed from the team.
  const keptIds = new Set(members.map((m) => m.id));
  for (const oldMember of existing?.members || []) {
    if (!keptIds.has(oldMember.id)) {
      await removeLogoFile(oldMember.logo_file);
    }
  }

  const row: MultiAgentTeamRow = {
    id: teamId,
    name,
    description: teamDescription,
    logo: teamLogo,
    logo_file: teamLogoFile,
    leader_json: JSON.stringify(leader),
    members_json: JSON.stringify(members),
    created_at: existing?.created_at || now,
    updated_at: now,
  };
  db.upsertMultiAgentTeam(row);

  return rowToTeam(row);
}

export async function deleteMultiAgentTeam(id: string): Promise<boolean> {
  const team = await getMultiAgentTeam(id);
  if (!team) return false;

  await removeLogoFile(team.logo_file);
  await removeLogoFile(team.leader.logo_file);
  for (const member of team.members) {
    await removeLogoFile(member.logo_file);
  }

  if (getActiveMultiAgentTeamId() === id) {
    db.setSetting(ACTIVE_MULTI_AGENT_TEAM_SETTING, '');
  }
  db.deleteMultiAgentTeam(id);
  return true;
}

export async function getMultiAgentLogo(
  teamId: string,
  agentId: string
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const team = await getMultiAgentTeam(teamId);
  if (!team) return null;

  let filePath: string | undefined;
  if (agentId === 'team') filePath = team.logo_file;
  else if (agentId === MULTI_AGENT_LEADER_ID) filePath = team.leader.logo_file;
  else filePath = team.members.find((m) => m.id === agentId)?.logo_file;

  if (!filePath || !fsSync.existsSync(filePath)) return null;
  const ext = path.extname(filePath).replace('.', '').toLowerCase();
  const contentType = EXTENSION_MIME[ext] || 'application/octet-stream';
  return { buffer: await fs.readFile(filePath), contentType };
}

// ==================== CHAT & AGENT RESOLUTION ====================

export function multiAgentStreamId(chatId: string, agentId: string): string {
  return agentId === MULTI_AGENT_LEADER_ID ? chatId : `${chatId}::${agentId}`;
}

export function resolveMultiAgentAgent(
  team: MultiAgentTeam,
  agentId: string
): MultiAgentAgentView | null {
  if (agentId === MULTI_AGENT_LEADER_ID) {
    return {
      agentId: MULTI_AGENT_LEADER_ID,
      name: team.leader.name,
      description: team.leader.description,
      system_prompt: team.leader.system_prompt,
      logo: team.leader.logo,
      isLeader: true,
    };
  }
  const member = team.members.find((m) => m.id === agentId);
  if (!member) return null;
  return {
    agentId: member.id,
    name: member.name,
    description: member.description,
    system_prompt: member.system_prompt,
    logo: member.logo,
    isLeader: false,
  };
}

export async function createMultiAgentChat(params: {
  teamId: string;
  workspace?: string;
  providerId?: string;
  modelId?: string;
}): Promise<{ chat: MultiAgentChatRow; sessionId: string }> {
  const team = await getMultiAgentTeam(params.teamId);
  if (!team) throw new Error('Multi-agent team not found.');

  const chatId = generate30DigitSessionId();
  const now = Date.now();
  const title = 'New Multi-Agent Chat';
  db.createMultiAgentChat({
    id: chatId,
    team_id: team.id,
    title,
    created_at: now,
    updated_at: now,
  });
  createNewSession({
    sessionId: chatId,
    title,
    workspace: params.workspace,
    providerId: params.providerId,
    modelId: params.modelId,
    scheduleId: team.id,
    origin: 'multi_agent',
  });
  const chat = db.getMultiAgentChat(chatId)!;
  return { chat, sessionId: chatId };
}

export async function appendMultiAgentUserPrompt(params: {
  chatId: string;
  agentId: string;
  prompt: string;
  attachments?: { name: string; path: string; size: number; type?: string }[];
}): Promise<{ userMessageId: string; streamId: string }> {
  const chat = db.getMultiAgentChat(params.chatId);
  if (!chat) throw new Error('Multi-agent chat not found.');

  const streamId = multiAgentStreamId(params.chatId, params.agentId);

  let finalPromptContent = params.prompt;
  if (params.attachments && params.attachments.length > 0) {
    const pathsFormatted = params.attachments
      .map((a) => `- ${a.name}: ${a.path}`)
      .join('\n');
    finalPromptContent = `${params.prompt}\n\n[System Attachment Notice: The user has attached the following file(s)/folder(s) in this chat session. Their absolute file paths in .mythgram/uploads are listed below. Please inspect and read them first using your file_read / file_list / read_directory tools before proceeding:]\n${pathsFormatted}`;
  }

  const userMsgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  db.createOrUpdateRamMessage({
    id: userMsgId,
    sessionId: streamId,
    role: 'user',
    content: finalPromptContent,
    attachmentsJson:
      params.attachments && params.attachments.length > 0
        ? JSON.stringify(params.attachments)
        : undefined,
    tokens: Math.ceil(finalPromptContent.length / 4),
    createdAt: Date.now(),
  });

  // The first leader request becomes the chat name shown in the chat history.
  if (
    params.agentId === MULTI_AGENT_LEADER_ID &&
    (chat.title === 'New Multi-Agent Chat' || !chat.title.trim())
  ) {
    const title = params.prompt.trim().slice(0, 64) || 'Multi-Agent Chat';
    db.updateMultiAgentChatTitle(params.chatId, title);
    db.updateSession(params.chatId, { title });
  }

  db.flushRamToSqlite();
  return { userMessageId: userMsgId, streamId };
}
