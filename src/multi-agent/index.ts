import { db, SessionRow } from '../db/index.js';
import { createNewSession, generate30DigitSessionId, getDefaultWorkspace } from '../session/index.js';
import {
  MultiAgentTeam,
  getMultiAgentTeam,
  memberStreamId,
  type MultiAgentContextMode,
  multiAgentOrigin,
  teamIdFromOrigin,
  getMultiAgentTeamLogo,
  getMultiAgentPersonaLogo,
  ensureMultiAgentStore,
} from './store.js';
import { appendMultiAgentUserMessage, generateMultiAgentId } from './engine.js';
import { runLeaderTurn } from './leader-agent.js';
import { agentEvents } from '../agents/agent.js';
import type { ContextManagementMode } from '../context/index.js';

export * from './store.js';
export { runLeaderTurn } from './leader-agent.js';
export { runMemberTurn } from './member-agent.js';
export {
  abortMultiAgentStream,
  isMultiAgentStreamRunning,
  generateMultiAgentId,
} from './engine.js';

/** Returns the team that owns a chat session (via `sessions.origin`). */
export async function getTeamForSession(sessionId: string): Promise<{
  session: SessionRow;
  team: MultiAgentTeam;
} | null> {
  const session = db.getSession(sessionId);
  if (!session) return null;
  const teamId = teamIdFromOrigin(session.origin);
  if (!teamId) return null;
  const team = await getMultiAgentTeam(teamId);
  if (!team) return null;
  return { session, team };
}

export interface MultiAgentChatSessionView {
  id: string;
  team_id: string;
  title: string;
  status: string;
  is_running: boolean;
  created_at: number;
  updated_at: number;
}

export async function listMultiAgentChatSessions(
  teamId?: string
): Promise<MultiAgentChatSessionView[]> {
  const { isMultiAgentStreamRunning } = await import('./engine.js');
  return db
    .listSessions()
    .filter((session) => {
      const originTeam = teamIdFromOrigin(session.origin);
      if (!originTeam) return false;
      return teamId ? originTeam === teamId : true;
    })
    .map((session) => ({
      id: session.id,
      team_id: teamIdFromOrigin(session.origin) || '',
      title: session.title,
      status: session.status,
      is_running: isMultiAgentStreamRunning(session.id) || session.status === 'running',
      created_at: session.created_at,
      updated_at: session.updated_at,
    }));
}

/**
 * Creates a multi-agent team chat session (30-char id) bound to a team. The first
 * leader request becomes the chat name, exactly like the main agent.
 */
export async function createMultiAgentChatSession(params: {
  teamId: string;
  title?: string;
  workspace?: string;
}): Promise<SessionRow> {
  const team = await getMultiAgentTeam(params.teamId);
  if (!team) throw new Error('Multi-agent team not found.');

  const session = createNewSession({
    sessionId: generate30DigitSessionId(),
    title: params.title || team.name,
    workspace: params.workspace || getDefaultWorkspace(),
    origin: multiAgentOrigin(team.id),
  });
  db.upsertMultiAgentSession({
    id: session.id,
    team_id: team.id,
    created_at: session.created_at,
  });
  return session;
}

/**
 * Full team-session snapshot for the extended ChatPage: leader first, then every
 * member, each with its own persisted messages so the left panel can switch participants.
 */
export async function getMultiAgentSessionSnapshot(sessionId: string) {
  const found = await getTeamForSession(sessionId);
  if (!found) return null;
  const { session, team } = found;
  const { isMultiAgentStreamRunning } = await import('./engine.js');

  const participants = [
    {
      id: team.leader.id,
      name: team.leader.name,
      description: team.leader.description,
      logo: team.leader.logo,
      is_leader: true,
      stream_id: sessionId,
      is_running: isMultiAgentStreamRunning(sessionId),
      message_count: db.getSessionMessages(sessionId).length,
    },
    ...team.members.map((member) => {
      const streamId = memberStreamId(sessionId, member.id);
      return {
        id: member.id,
        name: member.name,
        description: member.description,
        logo: member.logo,
        is_leader: false,
        stream_id: streamId,
        is_running: isMultiAgentStreamRunning(streamId),
        message_count: db.getSessionMessages(streamId).length,
      };
    }),
  ];

  return {
    session: {
      ...session,
      isRunning: isMultiAgentStreamRunning(sessionId) || session.status === 'running',
    },
    team,
    participants,
  };
}

/**
 * Sends a user prompt to a participant (leader by default, or any member by id/name).
 * The first leader request names the chat.
 */
export async function submitMultiAgentPrompt(params: {
  sessionId: string;
  prompt: string;
  targetId?: string;
  targetName?: string;
  workspace?: string;
  providerId?: string;
  modelId?: string;
}): Promise<{ session: SessionRow; userMessageId: string; targetName: string }> {
  const found = await getTeamForSession(params.sessionId);
  if (!found) throw new Error('Multi-agent chat session not found.');
  const { session, team } = found;

  const prompt = String(params.prompt || '');
  const isFirstRequest = db
    .getSessionMessages(session.id)
    .every((message) => message.role !== 'user');

  let updatedSession = session;
  if (isFirstRequest) {
    const title = prompt.trim().slice(0, 64) || team.name;
    updatedSession =
      db.updateSession(session.id, {
        title,
        workspace: params.workspace || session.workspace,
        provider_id: params.providerId || session.provider_id,
        model_id: params.modelId || session.model_id,
      }) || session;
  } else {
    const patch: Partial<SessionRow> = {};
    if (params.workspace) patch.workspace = params.workspace;
    if (params.providerId) patch.provider_id = params.providerId;
    if (params.modelId) patch.model_id = params.modelId;
    updatedSession = db.updateSession(session.id, patch) || session;
  }

  const pinnedMode = team.context_mode as MultiAgentContextMode;
  const contextMode: ContextManagementMode | undefined =
    pinnedMode ? (pinnedMode as ContextManagementMode) : undefined;

  const ctx = {
    team,
    sessionId: updatedSession.id,
    workspace: updatedSession.workspace,
    providerId: updatedSession.provider_id,
    modelId: updatedSession.model_id,
    contextMode,
  };

  const { memberStreamId: toStreamId, findTeamPersona } = await import('./store.js');

  // Member as the direct target of a user message.
  if (params.targetId || params.targetName) {
    const match = findTeamPersona(team, params.targetId || params.targetName || '');
    if (match && !match.isLeader) {
      const streamId = toStreamId(updatedSession.id, match.persona.id);
      appendMultiAgentUserMessage(streamId, prompt);
      db.updateSession(updatedSession.id, { status: 'running' });
      setImmediate(() => {
        void (async () => {
          try {
            const { runMemberTurn } = await import('./member-agent.js');
            const { loadMultiAgentBasePrompt } = await import('./prompt.js');
            const basePrompt = await loadMultiAgentBasePrompt(updatedSession.workspace);
            await runMemberTurn(ctx, match.persona, prompt, {
              basePrompt,
              recordUserMessage: false,
            });
          } catch (err) {
            console.error(`[MultiAgent] Member ${match.persona.name} error:`, err);
          } finally {
            db.updateSession(updatedSession.id, { status: 'completed' });
            db.flushRamToSqlite();
          }
        })();
      });
      return {
        session: updatedSession,
        userMessageId: generateMultiAgentId('mausr'),
        targetName: match.persona.name,
      };
    }
  }

  // Default: the team leader owns the conversation.
  db.updateSession(updatedSession.id, { status: 'running' });
  agentEvents.emit({
    type: 'session_status',
    sessionId: updatedSession.id,
    payload: { status: 'running' },
    timestamp: Date.now(),
  });

  setImmediate(() => {
    void (async () => {
      try {
        await runLeaderTurn(ctx, prompt);
      } catch (err) {
        console.error(`[MultiAgent] Leader error in ${updatedSession.id}:`, err);
      } finally {
        db.updateSession(updatedSession.id, { status: 'completed' });
        db.setStreamActive(updatedSession.id, false);
        db.flushRamToSqlite();
        agentEvents.emit({
          type: 'session_status',
          sessionId: updatedSession.id,
          payload: { status: 'completed' },
          timestamp: Date.now(),
        });
      }
    })();
  });

  return {
    session: updatedSession,
    userMessageId: generateMultiAgentId('mausr'),
    targetName: team.leader.name,
  };
}

/** Aborts every member stream of a team chat without requiring the team to still exist. */
export async function abortMultiAgentMemberStreams(sessionId: string): Promise<void> {
  const { abortMultiAgentStream } = await import('./engine.js');
  const teamSession = db.getMultiAgentSession(sessionId);
  const team = teamSession ? await getMultiAgentTeam(teamSession.team_id) : null;
  const personas = team ? team.members : [];
  for (const member of personas) {
    abortMultiAgentStream(memberStreamId(sessionId, member.id));
  }
}

export async function abortMultiAgentSession(sessionId: string): Promise<boolean> {
  const found = await getTeamForSession(sessionId);
  if (!found) return false;
  const { abortMultiAgentStream } = await import('./engine.js');
  const leaderAborted = abortMultiAgentStream(sessionId);
  let memberAborted = false;
  for (const member of found.team.members) {
    if (abortMultiAgentStream(memberStreamId(sessionId, member.id))) memberAborted = true;
  }
  db.setStreamActive(sessionId, false);
  db.updateSession(sessionId, { status: 'aborted' });
  db.flushRamToSqlite();
  agentEvents.emit({
    type: 'session_status',
    sessionId,
    payload: { status: 'aborted' },
    timestamp: Date.now(),
  });
  return leaderAborted || memberAborted;
}

export { ensureMultiAgentStore, getMultiAgentTeamLogo, getMultiAgentPersonaLogo };