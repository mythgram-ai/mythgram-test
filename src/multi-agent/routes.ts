import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { db } from '../db/index.js';
import { agentEvents } from '../agents/agent.js';
import {
  buildTeamRoster,
  deleteMultiAgentMember,
  deleteMultiAgentTeam,
  ensureMultiAgentThreads,
  getMultiAgentLogo,
  getMultiAgentSettings,
  getMultiAgentTeam,
  leaderAgentId,
  listMultiAgentTeams,
  saveMultiAgentTeam,
  updateMultiAgentSettings,
} from './index.js';
import {
  extractMultiAgentStreamEvent,
  getMultiAgentTeamView,
} from './runtime.js';
import {
  abortAgentRun,
  abortTeamRuns,
  getAgentStatus,
  isAgentRunning,
} from './engine.js';
import { abortLeaderAgent, runLeaderAgent } from './leader-agent.js';
import { abortMemberAgent, runMemberAgent } from './member-agent.js';
import { multiAgentEvents } from './events.js';
import { getPendingInteractionsForSession, resolveUserInteraction } from '../tools/interactive-store.js';

export const multiAgentRoutes = new Hono();
/**
 * Session-style routes for team agents. Mounted at `/api/sessions` so the standard chat
 * page (`/api/sessions/:id/...`) drives a team agent thread with no UI changes.
 * Each handler first checks the id is a known team thread and otherwise calls `next()`,
 * so normal chat sessions keep working.
 */
export const multiAgentSessionRoutes = new Hono();

function notFound(c: any) {
  return c.json({ ok: false, error: 'Team not found.' }, 404);
}

// ==================== SETTINGS ====================

multiAgentRoutes.get('/settings', (c) => {
  return c.json({ ok: true, settings: getMultiAgentSettings() });
});

multiAgentRoutes.post('/settings', async (c) => {
  try {
    const body = await c.req.json();
    const settings = updateMultiAgentSettings(body || {});
    return c.json({ ok: true, settings });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save settings' }, 400);
  }
});

// ==================== TEAMS ====================

multiAgentRoutes.get('/teams', async (c) => {
  await ensureMultiAgentTeams();
  const teams = await listMultiAgentTeams();
  return c.json({
    ok: true,
    teams: teams.map((team) => buildTeamSummary(team.id)),
  });
});

multiAgentRoutes.get('/teams/:id', async (c) => {
  const teamId = c.req.param('id');
  const view = getMultiAgentTeamView(teamId);
  if (!view) return notFound(c);
  return c.json({ ok: true, ...view });
});

multiAgentRoutes.post('/teams', async (c) => {
  try {
    const body = await c.req.json();
    const team = await saveMultiAgentTeam({
      id: body.id ? String(body.id) : undefined,
      name: String(body.name || ''),
      description: String(body.description || ''),
      leaderName: String(body.leaderName || body.leader_name || ''),
      leaderDescription: String(body.leaderDescription || body.leader_description || ''),
      leaderSystemPrompt: String(
        body.leaderSystemPrompt || body.leader_system_prompt || ''
      ),
      leaderLogoDataUrl:
        typeof body.leaderLogoDataUrl === 'string' && body.leaderLogoDataUrl.trim()
          ? body.leaderLogoDataUrl
          : undefined,
      useDefaultLeaderLogo: Boolean(body.useDefaultLeaderLogo),
      members: Array.isArray(body.members)
        ? body.members.map((m: any) => ({
            id: m.id ? String(m.id) : undefined,
            name: String(m.name || ''),
            description: String(m.description || ''),
            systemPrompt: String(m.systemPrompt || m.system_prompt || ''),
            logoDataUrl:
              typeof m.logoDataUrl === 'string' && m.logoDataUrl.trim()
                ? m.logoDataUrl
                : undefined,
            useDefaultLogo: Boolean(m.useDefaultLogo),
          }))
        : undefined,
    });
    return c.json({
      ok: true,
      team,
      teams: (await listMultiAgentTeams()).map((t) => buildTeamSummary(t.id)),
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save team' }, 400);
  }
});

multiAgentRoutes.delete('/teams/:id', async (c) => {
  const teamId = c.req.param('id');
  abortTeamRuns(teamId);
  const res = await deleteMultiAgentTeam(teamId);
  if (!res.deleted) return c.json({ ok: false, error: res.reason }, 400);
  return c.json({
    ok: true,
    teams: (await listMultiAgentTeams()).map((t) => buildTeamSummary(t.id)),
  });
});

multiAgentRoutes.delete('/teams/:id/members/:memberId', async (c) => {
  const teamId = c.req.param('id');
  const memberId = c.req.param('memberId');
  abortAgentRun(teamId, memberId);
  const res = await deleteMultiAgentMember(teamId, memberId);
  if (!res.deleted) return c.json({ ok: false, error: res.reason }, 400);
  const view = getMultiAgentTeamView(teamId);
  return c.json({ ok: true, ...view });
});

// ==================== LOGOS ====================

multiAgentRoutes.get('/teams/:id/leader-logo', async (c) => {
  const logo = await getMultiAgentLogo('leader', c.req.param('id'));
  if (!logo) return c.json({ ok: false, error: 'Logo not found' }, 404);
  return c.body(logo.buffer as any, 200, {
    'Content-Type': logo.contentType,
    'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});

multiAgentRoutes.get('/:memberId/logo', async (c) => {
  const logo = await getMultiAgentLogo('member', c.req.param('memberId'));
  if (!logo) return c.json({ ok: false, error: 'Logo not found' }, 404);
  return c.body(logo.buffer as any, 200, {
    'Content-Type': logo.contentType,
    'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});

// ==================== RUNTIME: RUN / ABORT ====================

/**
 * Inserts a user message into an agent's thread and starts that agent's run.
 * Shared by the lightweight `/messages` route, the team-chat page, and the
 * session-style routes the standard chat page uses (so both stay in sync).
 */
export function sendUserMessageToAgent(params: {
  teamId: string;
  agentId: string;
  content: string;
}): { ok: true; threadId: string; agentId: string } | { ok: false; error: string } {
  const { teamId, agentId } = params;
  const content = String(params.content || '').trim();
  if (!content) return { ok: false, error: 'message is required.' };

  const thread = db.getMultiAgentThreadByAgent(teamId, agentId);
  if (!thread) return { ok: false, error: 'Agent not found in this team.' };

  const msgId = `mauser_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  db.createOrUpdateRamMessage({
    id: msgId,
    sessionId: thread.id,
    role: 'user',
    content,
    tokens: Math.ceil(content.length / 4),
    createdAt: Date.now(),
  });
  db.flushRamToSqlite();

  multiAgentEvents.emit({
    type: 'user_message',
    teamId,
    payload: {
      threadId: thread.id,
      agentId,
      message: { id: msgId, role: 'user', content, created_at: Date.now() },
    },
    timestamp: Date.now(),
  });

  if (agentId === leaderAgentId(teamId)) {
    runLeaderAgent({ teamId, trigger: 'user' });
  } else {
    runMemberAgent({ teamId, memberId: agentId, trigger: 'user' });
  }

  return { ok: true, threadId: thread.id, agentId };
}

/** Aborts a specific team agent's run. */
export function abortTeamAgent(teamId: string, agentId: string): boolean {
  return agentId === leaderAgentId(teamId)
    ? abortLeaderAgent(teamId)
    : abortMemberAgent(teamId, agentId);
}

/** Resolves a team-agent thread id back to its team + agent. */
export function getTeamAgentByThread(
  threadId: string
): { teamId: string; agentId: string; thread: any } | null {
  const thread = db.getMultiAgentThread(threadId);
  if (!thread) return null;
  return { teamId: thread.team_id, agentId: thread.agent_id, thread };
}

/** User sends a message to a specific team agent (leader by default). */
multiAgentRoutes.post('/teams/:id/messages', async (c) => {
  const teamId = c.req.param('id');
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return notFound(c);

  const body = await c.req.json();
  const agentId = String(body.agentId || leaderAgentId(teamId));
  const res = sendUserMessageToAgent({
    teamId,
    agentId,
    content: String(body.message || body.prompt || ''),
  });
  if (!res.ok) return c.json(res, 400);
  return c.json({ ok: true, threadId: res.threadId, agentId: res.agentId });
});

multiAgentRoutes.post('/teams/:id/agents/:agentId/abort', (c) => {
  const teamId = c.req.param('id');
  const agentId = c.req.param('agentId');
  return c.json({ ok: true, aborted: abortTeamAgent(teamId, agentId) });
});

multiAgentRoutes.get('/teams/:id/agents/:agentId/status', (c) => {
  const teamId = c.req.param('id');
  const agentId = c.req.param('agentId');
  return c.json({ ok: true, status: getAgentStatus(teamId, agentId) });
});

// ==================== RUNTIME: STREAMS ====================

/** Live team-level event stream (queue updates, conversation log, per-agent status). */
multiAgentRoutes.get('/teams/:id/stream', (c) => {
  const teamId = c.req.param('id');
  return streamSSE(c, async (stream) => {
    const view = getMultiAgentTeamView(teamId);
    await stream.writeSSE({
      event: 'replay_snapshot',
      data: JSON.stringify(view),
    });

    let closed = false;
    const unsubscribe = multiAgentEvents.subscribe(teamId, (evt) => {
      if (closed) return;
      stream
        .writeSSE({ event: evt.type, data: JSON.stringify(evt) })
        .catch(() => {
          closed = true;
        });
    });
    stream.onAbort(() => {
      closed = true;
      unsubscribe();
    });

    while (!closed) {
      await stream.sleep(15000);
      if (closed) break;
      try {
        await stream.writeSSE({
          event: 'ping',
          data: JSON.stringify({ t: Date.now() }),
        });
      } catch {
        closed = true;
        break;
      }
    }
    unsubscribe();
  });
});

/** Live stream for a single agent thread, mirroring the normal chat stream contract. */
multiAgentRoutes.get('/teams/:id/agents/:agentId/stream', (c) => {
  const teamId = c.req.param('id');
  const agentId = c.req.param('agentId');
  const thread = db.getMultiAgentThreadByAgent(teamId, agentId);
  if (!thread) return notFound(c);

  return streamSSE(c, async (stream) => {
    const messages = db.getSessionMessages(thread.id);
    const activities = db.getSessionToolActivities(thread.id);
    await stream.writeSSE({
      event: 'replay_snapshot',
      data: JSON.stringify({
        thread: {
          ...thread,
          isRunning: isAgentRunning(teamId, agentId),
        },
        messages,
        activities,
      }),
    });

    let closed = false;
    const unsubscribe = agentEvents.subscribe(thread.id, (evt) => {
      if (closed) return;
      const payload = extractMultiAgentStreamEvent(evt);
      stream
        .writeSSE({ event: evt.type, data: JSON.stringify(payload) })
        .catch(() => {
          closed = true;
        });
    });
    stream.onAbort(() => {
      closed = true;
      unsubscribe();
    });

    while (!closed) {
      await stream.sleep(15000);
      if (closed) break;
      try {
        await stream.writeSSE({
          event: 'ping',
          data: JSON.stringify({ t: Date.now() }),
        });
      } catch {
        closed = true;
        break;
      }
    }
    unsubscribe();
  });
});

// ==================== SESSION-STYLE ROUTES (standard chat page) ====================
// The main ChatPage talks to a chat via `/api/sessions/:id/*`. These routes let the same
// page drive a team agent's thread (whose id IS an opaque session id), so team agents get
// the exact same UI as the main agent, with only a side panel added.

function sessionView(threadId: string, teamId: string, agentId: string) {
  const agent = getAgentStatus(teamId, agentId);
  const member = db.getMultiAgentMember(agentId);
  const team = db.getMultiAgentTeam(teamId);
  return {
    id: threadId,
    title: agent.name || team?.leader_name || 'Team Agent',
    workspace: db.getSetting('default_workspace', '') || '',
    provider_id: db.getSetting('active_provider', 'pollinations'),
    model_id: db.getSetting('active_model', 'openai'),
    status:
      agent.status === 'working'
        ? 'running'
        : agent.status === 'failed'
        ? 'error'
        : agent.status === 'aborted'
        ? 'aborted'
        : agent.status === 'completed'
        ? 'completed'
        : 'idle',
    isRunning: isAgentRunning(teamId, agentId),
    context_tokens: db.getMultiAgentThread(threadId)?.context_tokens || 0,
    teamId,
    agentId,
    agentRole: agent.role,
    agentName: agent.name,
    agentLogo: member?.logo
      ? `/api/multi-agent/${agentId}/logo`
      : team?.leader_logo
      ? `/api/multi-agent/teams/${teamId}/leader-logo`
      : null,
    created_at: db.getMultiAgentThread(threadId)?.created_at || Date.now(),
    updated_at: db.getMultiAgentThread(threadId)?.updated_at || Date.now(),
  };
}

multiAgentSessionRoutes.get('/sessions/:threadId', (c, next) => {
  const threadId = c.req.param('threadId');
  const located = getTeamAgentByThread(threadId);
  if (!located) return next();
  return c.json({
    session: sessionView(threadId, located.teamId, located.agentId),
    messages: db.getSessionMessages(threadId),
    activities: db.getSessionToolActivities(threadId),
    subAgentRuns: [],
    todos: [],
    pendingInteractions: getPendingInteractionsForSession(threadId),
    contextRuns: [],
    contextPaused: [],
    contextState: null,
    memoryAgent: { settings: { enabled: false }, timing: null, running: false, runs: [] },
  });
});

multiAgentSessionRoutes.post('/sessions/:threadId/prompt', async (c, next) => {
  const threadId = c.req.param('threadId');
  const located = getTeamAgentByThread(threadId);
  if (!located) return next();
  const body = await c.req.json().catch(() => ({}));
  let content = String(body.prompt || '');
  if (Array.isArray(body.attachments) && body.attachments.length > 0) {
    const paths = body.attachments
      .map((a: any) => `- ${a.name}: ${a.path}`)
      .join('\n');
    content += `\n\n[System Attachment Notice: The user has attached the following file(s)/folder(s). Their absolute file paths are listed below. Inspect them with your file tools first:]\n${paths}`;
  }
  const res = sendUserMessageToAgent({
    teamId: located.teamId,
    agentId: located.agentId,
    content,
  });
  if (!res.ok) return c.json(res, 400);
  return c.json({ ok: true, session: db.getMultiAgentThread(threadId) });
});

multiAgentSessionRoutes.post('/sessions/:threadId/abort', (c, next) => {
  const located = getTeamAgentByThread(c.req.param('threadId'));
  if (!located) return next();
  return c.json({ ok: true, aborted: abortTeamAgent(located.teamId, located.agentId) });
});

multiAgentSessionRoutes.post('/sessions/:threadId/interactive-response', async (c, next) => {
  const located = getTeamAgentByThread(c.req.param('threadId'));
  if (!located) return next();
  const body = await c.req.json();
  const promptId = String(body.promptId || body.toolCallId || '');
  if (!promptId) return c.json({ error: 'promptId is required' }, 400);
  const resolved = resolveUserInteraction(promptId, body.response);
  return c.json({ ok: true, resolved });
});

multiAgentSessionRoutes.get('/sessions/:threadId/stream', (c, next) => {
  const threadId = c.req.param('threadId');
  const located = getTeamAgentByThread(threadId);
  if (!located) return next();

  return streamSSE(c, async (stream) => {
    const messages = db.getSessionMessages(threadId);
    const activities = db.getSessionToolActivities(threadId);
    const pendingInteractions = getPendingInteractionsForSession(threadId);
    await stream.writeSSE({
      event: 'replay_snapshot',
      data: JSON.stringify({
        session: sessionView(threadId, located.teamId, located.agentId),
        messages,
        activities,
        subAgentRuns: [],
        todos: [],
        pendingInteractions,
        contextRuns: [],
        contextPaused: [],
        contextState: null,
        memoryAgent: { settings: { enabled: false }, timing: null, running: false, runs: [] },
      }),
    });

    let closed = false;
    const unsubscribe = agentEvents.subscribe(threadId, (evt) => {
      if (closed) return;
      stream
        .writeSSE({ event: evt.type, data: JSON.stringify(evt) })
        .catch(() => {
          closed = true;
        });
    });
    stream.onAbort(() => {
      closed = true;
      unsubscribe();
    });

    while (!closed) {
      await stream.sleep(15000);
      if (closed) break;
      try {
        await stream.writeSSE({
          event: 'ping',
          data: JSON.stringify({ t: Date.now() }),
        });
      } catch {
        closed = true;
        break;
      }
    }
    unsubscribe();
  });
});

// ==================== HELPERS ====================

function buildTeamSummary(teamId: string) {
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return null;
  const roster = buildTeamRoster(teamId);
  const threads = db.listMultiAgentThreads(teamId);
  const threadByAgent = new Map(threads.map((t) => [t.agent_id, t]));
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    leader_name: team.leader_name,
    leader_id: leaderAgentId(team.id),
    leader_logo: team.leader_logo
      ? `/api/multi-agent/teams/${team.id}/leader-logo?v=${team.updated_at}`
      : null,
    member_count: roster.members.length,
    running_count: threads.filter((t) => t.status === 'running').length,
    creating_at: team.created_at,
    updated_at: team.updated_at,
    members: roster.members.map((m) => {
      const thread = threadByAgent.get(m.agent_id);
      return {
        agent_id: m.agent_id,
        name: m.name,
        description: m.description,
        status: isAgentRunning(teamId, m.agent_id) ? 'working' : thread?.status || 'idle',
      };
    }),
  };
}

async function ensureMultiAgentTeams() {
  // Teams are created through the API; this exists so callers can rely on lazy init.
  return listMultiAgentTeams();
}
