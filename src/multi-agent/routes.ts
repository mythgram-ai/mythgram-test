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

export const multiAgentRoutes = new Hono();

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

/** User sends a message to a specific team agent (leader by default). */
multiAgentRoutes.post('/teams/:id/messages', async (c) => {
  const teamId = c.req.param('id');
  const team = db.getMultiAgentTeam(teamId);
  if (!team) return notFound(c);

  const body = await c.req.json();
  const agentId = String(body.agentId || leaderAgentId(teamId));
  const content = String(body.message || body.prompt || '').trim();
  if (!content) {
    return c.json({ ok: false, error: 'message is required.' }, 400);
  }

  const thread = db.getMultiAgentThreadByAgent(teamId, agentId);
  if (!thread) {
    return c.json({ ok: false, error: 'Agent not found in this team.' }, 400);
  }

  // Persist the user's message in the agent's own conversation thread.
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

  return c.json({ ok: true, threadId: thread.id, agentId });
});

multiAgentRoutes.post('/teams/:id/agents/:agentId/abort', (c) => {
  const teamId = c.req.param('id');
  const agentId = c.req.param('agentId');
  const aborted =
    agentId === leaderAgentId(teamId)
      ? abortLeaderAgent(teamId)
      : abortMemberAgent(teamId, agentId);
  return c.json({ ok: true, aborted });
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
