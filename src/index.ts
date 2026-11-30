import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { initDataDir, getDataDir } from './datadir/index.js';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { db, SlideItem } from './db/index.js';
import {
  getAllResolvedProviders,
  fetchModelsForProvider,
  BUILTIN_PROVIDERS_MAP,
  getProviderRuntimeCredentials,
} from './providers/index.js';
import {
  ALL_TOOLS,
  SUB_AGENT_ALLOWED_TOOLS,
  getOpenAIToolsList,
} from './tools/index.js';
import {
  submitUserPromptToSession,
  abortSessionRun,
  isSessionRunning,
  getDefaultWorkspace,
  setDefaultWorkspace,
  generate30DigitSessionId,
} from './session/index.js';
import { agentEvents } from './agents/agent.js';
import { isSubAgentRunning } from './agents/sub-agent.js';
import { listWorkspaceTree, InteractiveTerminalSession } from './worker/index.js';
import {
  listArtifacts,
  getArtifactById,
  updateArtifact,
  deleteArtifact,
  ensureArtifactsStore,
} from './artifacts/index.js';
import {
  listAllSubAgents,
  createOrUpdateCustomSubAgent,
  deleteCustomSubAgent,
  ensureSubAgentsStore,
  RESTRICTED_SUB_AGENT_TOOLS,
} from './sub-agents/index.js';
import {
  ensureMultiAgentStore,
  listMultiAgentTeams,
  getMultiAgentTeam,
  createOrUpdateMultiAgentTeam,
  deleteMultiAgentTeam,
  setActiveMultiAgentTeam,
  getActiveMultiAgentTeamId,
  getMultiAgentLogo,
  toPublicTeam,
  resolveMultiAgentAgent,
  multiAgentStreamId,
  createMultiAgentChat,
  appendMultiAgentUserPrompt,
  MULTI_AGENT_LEADER_ID,
} from './multi-agent/index.js';
import {
  runLeaderAgentLoop,
} from './multi-agent/leader-agent.js';
import {
  runMemberAgentLoop,
} from './multi-agent/member-agent.js';
import {
  abortMultiAgentAgent,
  isMultiAgentAgentRunning,
  buildMultiAgentSystemPrompt,
} from './multi-agent/runtime.js';
import {
  listCustomAgents,
  createOrUpdateCustomAgent,
  deleteCustomAgent,
  ensureCustomAgentsStore,
  getActiveCustomAgentId,
  setActiveCustomAgent,
  getCustomAgentLogo,
} from './custom-agents/index.js';
import {
  listSkills,
  getSkillDetail,
  createOrUpdateManualSkill,
  deleteSkill,
  ensureSkillsStore,
} from './skills/index.js';
import {
  ensureCheckpointStore,
  listCheckpoints,
  getCheckpoint,
  createCheckpoint,
  updateCheckpoint,
  deleteCheckpoint,
  restoreCheckpoint,
  listBackups,
  deleteBackup,
  restoreBackup,
} from './checkpoint/index.js';
import {
  listMemoryEntries,
  getMemoryEntry,
  createMemoryEntry,
  updateMemoryEntry,
  deleteMemoryEntry,
  restoreDefaultMemoryFiles,
  ensureMemoryStore,
} from './memory/index.js';
import {
  memoryAgentEvents,
  getMemoryAgentSettings,
  getMemoryAgentSettingsLimits,
  updateMemoryAgentSettings,
  getMemoryAgentSessionView,
  getMemoryAgentRunDetail,
  getMemoryAgentTiming,
  stopMemoryAgentTiming,
  runMemoryAgentForSession,
  startMemoryAgentScheduler,
  resetMemoryAgentScheduler,
  abortMemoryAgentRun,
  stopMemoryAgentForSession,
  recoverInterruptedMemoryAgentRuns,
} from './memory/agent/index.js';
import {
  listKnowledgeEntries,
  getKnowledgeEntry,
  createKnowledgeFromText,
  createKnowledgeFromPath,
  createKnowledgeFromDocs,
  createKnowledgeFromCurl,
  updateKnowledgeEntry,
  deleteKnowledgeEntry,
  ensureKnowledgeStore,
} from './knowledge/index.js';
import {
  getMaskedWebSearchSettings,
  updateWebSearchSettings,
  webSearch,
  imageSearch,
} from './web-search/index.js';
import {
  resolveUserInteraction,
  getPendingInteractionsForSession,
} from './tools/interactive-store.js';
import {
  initializeMcp,
  listMcpServerViews,
  addAndConnectLocal,
  addAndConnectRemote,
  updateMcpServer,
  refreshServerCache,
  mcpManager,
  normalizeLocalConfig,
  ensureMcpStore,
} from './mcp/index.js';
import {
  checkConnectorConnection,
  disconnectConnector,
  getConnectorSettings,
  listConnectorViews,
  refreshConnectorToolCache,
  resetConnectorStoreCache,
  startConnectorConnection,
  updateConnectorSettings,
} from './connector/index.js';
import {
  ensureTtsStore,
  getTtsSettings,
  updateTtsSettings,
  getLocalTtsStatus,
  startLocalTtsService,
  stopLocalTtsService,
  clearLocalTtsLogs,
} from './tts/index.js';
import {
  getAcpSettingsPayload,
  setConfiguredAcpAgentId,
} from './acp/settings.js';
import {
  ensureCronStore,
  startCronEngine,
  stopCronEngine,
  listSchedules,
  getSchedule,
  createSchedule,
  updateSchedule,
  deleteSchedule,
  runScheduleNow,
  stopSchedule,
  duplicateSchedule,
  setScheduleEnabled,
  getScheduleRuns,
  getScheduleRun,
  previewScheduleInput,
  rotateWebhookCredentials,
  handleWebhookByToken,
  simulateWebhook,
  getCronEngineStatus,
  isScheduleRunning,
  webhookSecretPreview,
  getTimezoneList,
  webhookPublicView,
} from './cron/index.js';
import type { ScheduleDefinition } from './cron/index.js';
import {
  listProfiles,
  getActiveProfileView,
  createProfile,
  updateProfile,
  duplicateProfile,
  activateProfile,
  deleteProfile,
  resetProfileData,
  getProfileLogo,
  exportProfileArchive,
  ensureProfilesStore,
} from './profiles/index.js';
import {
  contextEvents,
  getContextSettings,
  updateContextSettings,
  getActiveContextState,
  clearActiveContextState,
  listContextRunsForSession,
  listAllRecentContextRuns,
  getContextRunById,
  getPausedTargetsForSession,
  prepareManagedAgentContext,
  estimateTextTokens,
} from './context/index.js';

// Initialize .mythgram datadir and stores immediately on startup
initDataDir();
void ensureArtifactsStore();
void ensureSubAgentsStore();
void ensureMultiAgentStore();
void ensureCustomAgentsStore();
void ensureSkillsStore();
void ensureCheckpointStore();
void ensureMemoryStore();
void ensureKnowledgeStore();
void ensureMcpStore();
void ensureTtsStore();
void ensureCronStore();
void ensureProfilesStore();
void initializeMcp();
void refreshConnectorToolCache();
void startCronEngine().catch((err) => {
  console.error('[Cron] Failed to start automation engine:', err);
});

// A restart cannot resume an in-flight LLM stream: mark stale runs aborted, then re-arm
// any persisted memory-agent countdowns.
recoverInterruptedMemoryAgentRuns();
startMemoryAgentScheduler();

const app = new Hono();
app.use('*', cors());

// ==================== HEALTH & INFO ====================
app.get('/api/health', (c) => {
  const paths = getDataDir();
  return c.json({
    ok: true,
    agent: 'mythgram',
    version: '1.0.0',
    dataDir: paths.dataDir,
    defaultWorkspace: getDefaultWorkspace(),
    toolsCount: ALL_TOOLS.length,
  });
});

app.get('/api/tools', (c) => {
  return c.json({
    tools: getOpenAIToolsList(true),
  });
});

// ==================== SETTINGS & PROVIDERS ====================
app.get('/api/settings', (c) => {
  const allSettings = db.getAllSettings();
  const providers = getAllResolvedProviders();
  return c.json({
    activeProvider: allSettings.active_provider || 'pollinations',
    activeModel: allSettings.active_model || 'openai',
    reasoningEffort: allSettings.reasoning_effort || 'default',
    defaultWorkspace: getDefaultWorkspace(),
    providers,
  });
});

app.post('/api/settings', async (c) => {
  const body = await c.req.json();
  if (body.activeProvider !== undefined) {
    db.setSetting('active_provider', String(body.activeProvider));
  }
  if (body.activeModel !== undefined) {
    db.setSetting('active_model', String(body.activeModel));
  }
  if (body.reasoningEffort !== undefined) {
    db.setSetting('reasoning_effort', String(body.reasoningEffort));
  }
  if (body.defaultWorkspace !== undefined) {
    setDefaultWorkspace(String(body.defaultWorkspace));
  }
  return c.json({ ok: true });
});

// ==================== CONTEXT MANAGEMENT (src/context) ====================
app.get('/api/context/settings', (c) => {
  return c.json({
    ok: true,
    settings: getContextSettings(),
  });
});

app.post('/api/context/settings', async (c) => {
  try {
    const body = await c.req.json();
    const settings = updateContextSettings(body || {});
    return c.json({ ok: true, settings });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to update context settings' },
      400
    );
  }
});

app.get('/api/context/runs', (c) => {
  const sessionId = c.req.query('sessionId');
  const targetId = c.req.query('targetId') || undefined;
  const runs = sessionId
    ? listContextRunsForSession(sessionId, targetId)
    : listAllRecentContextRuns(60);
  const paused = sessionId ? getPausedTargetsForSession(sessionId, targetId) : [];
  const state = sessionId
    ? getActiveContextState(targetId || sessionId, sessionId)
    : null;
  return c.json({
    ok: true,
    settings: getContextSettings(),
    runs,
    paused,
    state,
  });
});

app.get('/api/context/runs/:runId', (c) => {
  const run = getContextRunById(c.req.param('runId'));
  if (!run) return c.json({ ok: false, error: 'Context run not found' }, 404);
  return c.json({ ok: true, run });
});

app.post('/api/sessions/:id/context/trigger', async (c) => {
  const sessionId = c.req.param('id');
  const session = db.getSession(sessionId);
  if (!session) return c.json({ ok: false, error: 'Session not found' }, 404);

  const targetId = c.req.query('targetId') || sessionId;

  try {
    const body = await c.req.json().catch(() => ({}));
    const method: 'compact' | 'sliding' =
      body.method === 'sliding'
        ? 'sliding'
        : body.method === 'compact'
        ? 'compact'
        : getContextSettings().mode === 'sliding'
        ? 'sliding'
        : 'compact';

    const creds = getProviderRuntimeCredentials(session.provider_id, session.model_id);
    const historyRows = db.getSessionMessages(targetId);

    const chat = db.getMultiAgentChat(sessionId);
    let scope: 'main' | 'multi_agent' = 'main';
    let agentId = MULTI_AGENT_LEADER_ID;
    let agentName = 'Mythgram Main Agent (Manual Trigger)';
    let sysPrompt = `You are Mythgram, an autonomous AI agent. Active workspace: ${session.workspace}`;

    if (chat) {
      const team = await getMultiAgentTeam(chat.team_id);
      if (!team) return c.json({ ok: false, error: 'Multi-agent team not found' }, 404);

      if (targetId !== sessionId) {
        const prefix = `${sessionId}::`;
        if (!targetId.startsWith(prefix)) {
          return c.json({ ok: false, error: 'Invalid context target' }, 400);
        }
        agentId = targetId.slice(prefix.length);
      }

      const agent = resolveMultiAgentAgent(team, agentId);
      if (!agent) return c.json({ ok: false, error: 'Team agent not found' }, 404);

      scope = 'multi_agent';
      agentName = agent.isLeader
        ? `Team Leader: ${agent.name}`
        : `Team Member: ${agent.name}`;
      sysPrompt = buildMultiAgentSystemPrompt(
        agent.system_prompt,
        team.name,
        agent.isLeader,
        session.workspace
      );
    } else if (targetId !== sessionId) {
      return c.json({ ok: false, error: 'Invalid context target' }, 400);
    }

    const result = await prepareManagedAgentContext({
      sessionId,
      targetId,
      scope,
      agentName,
      providerId: session.provider_id,
      modelId: session.model_id,
      contextWindow: creds.contextWindow,
      systemPrompt: sysPrompt,
      historyRows,
      forceMethod: method,
    });

    if (scope === 'multi_agent') {
      db.upsertMultiAgentAgentContext({
        chat_id: sessionId,
        agent_id: agentId,
        context_tokens: result.totalContextTokens,
        context_window: creds.contextWindow,
        updated_at: Date.now(),
      });
      if (agentId === MULTI_AGENT_LEADER_ID) {
        db.updateSession(sessionId, { context_tokens: result.totalContextTokens });
      }
    } else {
      db.updateSession(sessionId, { context_tokens: result.totalContextTokens });
    }

    agentEvents.emit({
      type: 'context_usage',
      sessionId: targetId,
      payload: {
        contextTokens: result.totalContextTokens,
        contextWindow: creds.contextWindow,
      },
      timestamp: Date.now(),
    });

    return c.json({
      ok: true,
      triggered: result.triggered,
      methodUsed: result.methodUsed,
      runRecord: result.runRecord || null,
      totalContextTokens: result.totalContextTokens,
      state: result.state,
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to trigger context operation' },
      400
    );
  }
});

app.post('/api/sessions/:id/context/reset', (c) => {
  const sessionId = c.req.param('id');
  const targetId = c.req.query('targetId') || sessionId;
  clearActiveContextState(targetId);
  return c.json({
    ok: true,
    state: getActiveContextState(targetId, sessionId),
  });
});

app.get('/api/sessions/:id/context/stream', (c) => {
  const sessionId = c.req.param('id');
  const targetId = c.req.query('targetId') || undefined;

  return streamSSE(c, async (stream) => {
    const runs = listContextRunsForSession(sessionId, targetId);
    const paused = getPausedTargetsForSession(sessionId, targetId);
    const state = getActiveContextState(targetId || sessionId, sessionId);
    const settings = getContextSettings();

    await stream.writeSSE({
      event: 'context_snapshot',
      data: JSON.stringify({
        sessionId,
        targetId: targetId || sessionId,
        settings,
        state,
        runs,
        paused,
      }),
    });

    let closed = false;
    const unsubscribe = contextEvents.subscribeSession(sessionId, (evt) => {
      if (closed) return;
      if (targetId) {
        const evtTarget = (evt as any).targetId || (evt as any).payload?.targetId;
        if (evtTarget && evtTarget !== targetId) return;
      }
      stream
        .writeSSE({
          event: evt.type,
          data: JSON.stringify(evt),
        })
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

// ==================== PROFILES (isolated workspaces) ====================
async function reloadProfileRuntime(): Promise<void> {
  try {
    stopCronEngine();
    await startCronEngine();
  } catch (err) {
    console.error('[Profiles] Failed to restart automation engine:', err);
  }
  try {
    mcpManager.resetAll();
    resetConnectorStoreCache();
    await initializeMcp();
    await refreshConnectorToolCache();
  } catch (err) {
    console.error('[Profiles] Failed to reinitialize MCP after profile switch:', err);
  }
  try {
    resetMemoryAgentScheduler();
    startMemoryAgentScheduler();
  } catch (err) {
    console.error('[Profiles] Failed to restart memory agent scheduler:', err);
  }
}

function parseLogoSource(value: unknown): 'preset' | 'upload' | undefined {
  return value === 'preset' || value === 'upload' ? value : undefined;
}

app.get('/api/profiles', async (c) => {
  const data = await listProfiles();
  return c.json({ ok: true, ...data });
});

app.get('/api/profiles/active', async (c) => {
  const profile = await getActiveProfileView();
  return c.json({ ok: true, profile });
});

app.post('/api/profiles', async (c) => {
  try {
    const body = await c.req.json();
    const profile = await createProfile({
      name: String(body.name || ''),
      description: String(body.description || ''),
      logoDataUrl:
        typeof body.logoDataUrl === 'string' && body.logoDataUrl.trim()
          ? body.logoDataUrl
          : undefined,
      logoSource: parseLogoSource(body.logoSource),
      useDefaultLogo: Boolean(body.useDefaultLogo),
    });
    const data = await listProfiles();
    return c.json({ ok: true, profile, ...data });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to create profile' }, 400);
  }
});

app.patch('/api/profiles/:id', async (c) => {
  try {
    const body = await c.req.json();
    const profile = await updateProfile(c.req.param('id'), {
      name: body.name === undefined ? undefined : String(body.name),
      description: body.description === undefined ? undefined : String(body.description),
      logoDataUrl:
        typeof body.logoDataUrl === 'string' && body.logoDataUrl.trim()
          ? body.logoDataUrl
          : undefined,
      logoSource: parseLogoSource(body.logoSource),
      useDefaultLogo: Boolean(body.useDefaultLogo),
    });
    const data = await listProfiles();
    return c.json({ ok: true, profile, ...data });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update profile' }, 400);
  }
});

app.post('/api/profiles/:id/activate', async (c) => {
  try {
    const profile = await activateProfile(c.req.param('id'));
    void reloadProfileRuntime();
    const data = await listProfiles();
    return c.json({ ok: true, profile, ...data });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to switch profile' }, 400);
  }
});

app.post('/api/profiles/:id/duplicate', async (c) => {
  try {
    const profile = await duplicateProfile(c.req.param('id'));
    const data = await listProfiles();
    return c.json({ ok: true, profile, ...data });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to duplicate profile' }, 400);
  }
});

app.post('/api/profiles/:id/reset', async (c) => {
  try {
    const id = c.req.param('id');
    const before = await getActiveProfileView();
    await resetProfileData(id);
    if (before.id === id) void reloadProfileRuntime();
    const data = await listProfiles();
    return c.json({ ok: true, ...data });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to reset profile data' }, 400);
  }
});

app.delete('/api/profiles/:id', async (c) => {
  try {
    const id = c.req.param('id');
    const before = await getActiveProfileView();
    await deleteProfile(id);
    if (before.id === id) void reloadProfileRuntime();
    const data = await listProfiles();
    return c.json({ ok: true, ...data });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to delete profile' }, 400);
  }
});

app.get('/api/profiles/:id/logo', async (c) => {
  const logo = await getProfileLogo(c.req.param('id'));
  if (!logo) return c.json({ ok: false, error: 'Logo not found' }, 404);
  return c.body(logo.buffer as any, 200, {
    'Content-Type': logo.contentType,
    'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});

app.get('/api/profiles/:id/export', async (c) => {
  try {
    const { filePath, fileName } = await exportProfileArchive(c.req.param('id'));
    return c.body(Readable.toWeb(createReadStream(filePath)) as any, 200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'X-Content-Type-Options': 'nosniff',
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to export profile' }, 400);
  }
});

app.get('/api/providers', (c) => {
  return c.json({
    providers: getAllResolvedProviders(),
  });
});

app.post('/api/providers/save', async (c) => {
  const body = await c.req.json();
  const providerId = String(body.id || `custom_${Date.now()}`);
  const isBuiltin = BUILTIN_PROVIDERS_MAP.has(providerId);
  const existing = db.getProviderConfig(providerId);
  const builtin = BUILTIN_PROVIDERS_MAP.get(providerId);

  const apiKey =
    body.apiKey !== undefined && !String(body.apiKey).startsWith('••••')
      ? String(body.apiKey)
      : existing?.api_key ?? '';

  db.saveProviderConfig({
    provider_id: providerId,
    name: body.name || existing?.name || builtin?.name || providerId,
    base_url: body.baseUrl || existing?.base_url || builtin?.baseUrl || '',
    api_key: apiKey,
    models_url: body.modelsUrl ?? existing?.models_url ?? builtin?.modelsUrl,
    selected_model: body.selectedModel ?? existing?.selected_model ?? '',
    is_custom: isBuiltin ? 0 : 1,
    manual_context_limit:
      body.manualContextLimit !== undefined
        ? body.manualContextLimit
        : existing?.manual_context_limit,
    manual_vision_support:
      body.manualVisionSupport !== undefined
        ? body.manualVisionSupport === null
          ? null
          : body.manualVisionSupport
          ? 1
          : 0
        : existing?.manual_vision_support,
  });

  if (body.setAsActive) {
    db.setSetting('active_provider', providerId);
    if (body.selectedModel) {
      db.setSetting('active_model', body.selectedModel);
    }
  }

  return c.json({
    ok: true,
    providers: getAllResolvedProviders(),
  });
});

app.delete('/api/providers/:id', (c) => {
  const id = c.req.param('id');
  if (BUILTIN_PROVIDERS_MAP.has(id)) {
    return c.json({ error: 'Cannot delete a built-in provider' }, 400);
  }
  db.deleteProviderConfig(id);
  return c.json({
    ok: true,
    providers: getAllResolvedProviders(),
  });
});

app.post('/api/providers/:id/fetch-models', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  try {
    const models = await fetchModelsForProvider(
      id,
      body.baseUrl,
      body.apiKey,
      body.modelsUrl
    );
    return c.json({
      ok: true,
      models,
      providers: getAllResolvedProviders(),
    });
  } catch (err: any) {
    return c.json(
      {
        ok: false,
        error: err?.message || 'Failed to fetch models from provider',
      },
      400
    );
  }
});

// ==================== WORKSPACE & FILES ====================
app.get('/api/workspace', async (c) => {
  const currentWorkspace = c.req.query('path') || getDefaultWorkspace();
  const resolved = path.resolve(currentWorkspace);
  const parentDir = path.dirname(resolved);
  const folders = await listWorkspaceTree(resolved, {
    onlyDirectories: true,
    maxDepth: 2,
  });

  return c.json({
    defaultWorkspace: getDefaultWorkspace(),
    currentPath: resolved,
    parentPath: parentDir !== resolved ? parentDir : null,
    homeDir: os.homedir(),
    folders,
  });
});

app.post('/api/workspace/mkdir', async (c) => {
  const body = await c.req.json();
  const parentDir = path.resolve(body.parentPath || getDefaultWorkspace());
  const folderName = String(body.folderName || '').trim();
  if (!folderName) {
    return c.json({ error: 'Folder name is required' }, 400);
  }
  const newFolderPath = path.join(parentDir, folderName);
  await fs.mkdir(newFolderPath, { recursive: true });
  return c.json({
    ok: true,
    createdPath: newFolderPath,
  });
});

app.get('/api/files/tree', async (c) => {
  const workspacePath = c.req.query('path') || getDefaultWorkspace();
  const depth = Number(c.req.query('depth') || 4);
  const tree = await listWorkspaceTree(workspacePath, {
    onlyDirectories: false,
    maxDepth: depth,
  });
  return c.json({
    root: path.resolve(workspacePath),
    tree,
  });
});

app.get('/api/files/read', async (c) => {
  const filePath = c.req.query('path');
  if (!filePath) return c.json({ error: 'Missing path parameter' }, 400);
  try {
    const stat = await fs.stat(filePath);
    if (stat.size > 5 * 1024 * 1024) {
      return c.json({
        path: filePath,
        size: stat.size,
        truncated: true,
        content: '[File exceeds 5MB preview limit]',
      });
    }
    const content = await fs.readFile(filePath, 'utf-8');
    return c.json({
      path: filePath,
      size: stat.size,
      content,
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'Unable to read file' }, 404);
  }
});

app.get('/api/files/download', async (c) => {
  const filePath = c.req.query('path');
  if (!filePath) return c.json({ error: 'Missing path parameter' }, 400);
  try {
    const buf = await fs.readFile(filePath);
    const filename = path.basename(filePath);
    return new Response(buf, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
      },
    });
  } catch (err: any) {
    return c.json({ error: err?.message || 'File not found' }, 404);
  }
});

// ==================== ARTIFACTS (.mythgram/artifacts) ====================
app.get('/api/artifacts', async (c) => {
  const artifacts = await listArtifacts();
  return c.json({ ok: true, artifacts });
});

app.get('/api/artifacts/:id', async (c) => {
  const id = c.req.param('id');
  const found = await getArtifactById(id);
  if (!found) return c.json({ error: 'Artifact not found' }, 404);
  return c.json({ ok: true, ...found });
});

app.put('/api/artifacts/:id', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const updated = await updateArtifact(id, {
    title: body.title ?? body.name,
    description: body.description,
    type: body.type,
    content: body.content,
  });
  if (!updated) return c.json({ error: 'Artifact not found' }, 404);
  return c.json({ ok: true, artifact: updated });
});

app.delete('/api/artifacts/:id', async (c) => {
  const id = c.req.param('id');
  const deleted = await deleteArtifact(id);
  return c.json({ ok: deleted });
});

// ==================== SUB-AGENTS (.mythgram/sub-agents) ====================
app.get('/api/sub-agents', async (c) => {
  const subAgents = await listAllSubAgents();
  return c.json({
    ok: true,
    subAgents,
    allowedTools: SUB_AGENT_ALLOWED_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
    })),
    restrictedTools: Array.from(RESTRICTED_SUB_AGENT_TOOLS),
  });
});

app.get('/api/sub-agents/allowed-tools', (c) => {
  return c.json({
    ok: true,
    tools: SUB_AGENT_ALLOWED_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
    })),
    restrictedTools: Array.from(RESTRICTED_SUB_AGENT_TOOLS),
  });
});

app.post('/api/sub-agents', async (c) => {
  try {
    const body = await c.req.json();
    // Support creating 1 or multiple sub-agents in one call
    if (Array.isArray(body.agents)) {
      const created = [];
      for (const item of body.agents) {
        const sub = await createOrUpdateCustomSubAgent({
          name: String(item.name || ''),
          description: String(item.description || ''),
          systemPrompt: String(item.systemPrompt || item.system_prompt || ''),
          tools: Array.isArray(item.tools) ? item.tools : undefined,
        });
        created.push(sub);
      }
      const subAgents = await listAllSubAgents();
      return c.json({ ok: true, created, subAgents });
    }

    const created = await createOrUpdateCustomSubAgent({
      name: String(body.name || ''),
      description: String(body.description || ''),
      systemPrompt: String(body.systemPrompt || body.system_prompt || ''),
      tools: Array.isArray(body.tools) ? body.tools : undefined,
    });
    const subAgents = await listAllSubAgents();
    return c.json({ ok: true, created: [created], subAgents });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save sub-agent' }, 400);
  }
});

app.delete('/api/sub-agents/:name', async (c) => {
  const name = c.req.param('name');
  const res = await deleteCustomSubAgent(name);
  if (!res.deleted) {
    return c.json({ ok: false, error: res.reason || 'Cannot delete sub-agent' }, 400);
  }
  const subAgents = await listAllSubAgents();
  return c.json({ ok: true, subAgents });
});

app.get('/api/sub-agent-runs/:runId', (c) => {
  const runId = c.req.param('runId');
  const run = db.getSubAgentRun(runId);
  if (!run) return c.json({ error: 'Sub-agent run not found' }, 404);
  const messages = db.getSessionMessages(runId);
  const activities = db.getSessionToolActivities(runId);
  return c.json({
    ok: true,
    run: {
      ...run,
      isRunning: isSubAgentRunning(runId),
    },
    messages,
    activities,
  });
});

app.get('/api/sub-agent-runs/:runId/stream', (c) => {
  const runId = c.req.param('runId');

  return streamSSE(c, async (stream) => {
    const run = db.getSubAgentRun(runId);
    const messages = db.getSessionMessages(runId);
    const activities = db.getSessionToolActivities(runId);

    await stream.writeSSE({
      event: 'replay_snapshot',
      data: JSON.stringify({
        run: run
          ? {
              ...run,
              isRunning: isSubAgentRunning(runId),
            }
          : null,
        messages,
        activities,
      }),
    });

    let closed = false;
    const unsubscribe = agentEvents.subscribe(runId, (evt) => {
      if (closed) return;
      stream
        .writeSSE({
          event: evt.type,
          data: JSON.stringify(evt),
        })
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

// ==================== MULTI-AGENT TEAMS & CHATS (src/multi-agent) ====================
app.get('/api/multi-agent/teams', async (c) => {
  const teams = await listMultiAgentTeams();
  return c.json({
    ok: true,
    teams: teams.map(toPublicTeam),
    activeTeamId: getActiveMultiAgentTeamId() || null,
  });
});

app.post('/api/multi-agent/teams', async (c) => {
  try {
    const body = await c.req.json();
    const team = await createOrUpdateMultiAgentTeam(body);
    const teams = await listMultiAgentTeams();
    return c.json({
      ok: true,
      team: toPublicTeam(team),
      teams: teams.map(toPublicTeam),
      activeTeamId: getActiveMultiAgentTeamId() || null,
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to save multi-agent team' },
      400
    );
  }
});

app.put('/api/multi-agent/teams/:id', async (c) => {
  try {
    const body = await c.req.json();
    const team = await createOrUpdateMultiAgentTeam({ ...body, id: c.req.param('id') });
    const teams = await listMultiAgentTeams();
    return c.json({
      ok: true,
      team: toPublicTeam(team),
      teams: teams.map(toPublicTeam),
      activeTeamId: getActiveMultiAgentTeamId() || null,
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to update multi-agent team' },
      400
    );
  }
});

app.post('/api/multi-agent/teams/deactivate', async (c) => {
  await setActiveMultiAgentTeam(null);
  const teams = await listMultiAgentTeams();
  return c.json({ ok: true, teams: teams.map(toPublicTeam), activeTeamId: null });
});

app.post('/api/multi-agent/teams/:id/activate', async (c) => {
  try {
    const activeTeamId = await setActiveMultiAgentTeam(c.req.param('id'));
    const teams = await listMultiAgentTeams();
    return c.json({ ok: true, teams: teams.map(toPublicTeam), activeTeamId });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to activate multi-agent team' },
      400
    );
  }
});

app.delete('/api/multi-agent/teams/:id', async (c) => {
  const deleted = await deleteMultiAgentTeam(c.req.param('id'));
  if (!deleted) {
    return c.json({ ok: false, error: 'Multi-agent team not found' }, 404);
  }
  const teams = await listMultiAgentTeams();
  return c.json({
    ok: true,
    teams: teams.map(toPublicTeam),
    activeTeamId: getActiveMultiAgentTeamId() || null,
  });
});

app.get('/api/multi-agent/teams/:id/logo/:agentId', async (c) => {
  const logo = await getMultiAgentLogo(c.req.param('id'), c.req.param('agentId'));
  if (!logo) return c.json({ ok: false, error: 'Logo not found' }, 404);
  return c.body(logo.buffer as any, 200, {
    'Content-Type': logo.contentType,
    'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});

app.get('/api/multi-agent/teams/:id', async (c) => {
  const team = await getMultiAgentTeam(c.req.param('id'));
  if (!team) return c.json({ ok: false, error: 'Multi-agent team not found' }, 404);
  return c.json({ ok: true, team: toPublicTeam(team) });
});

app.post('/api/multi-agent/teams/:id/chat', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const result = await createMultiAgentChat({
      teamId: c.req.param('id'),
      workspace: body.workspace ? String(body.workspace) : undefined,
      providerId: body.providerId ? String(body.providerId) : undefined,
      modelId: body.modelId ? String(body.modelId) : undefined,
    });
    return c.json({
      ok: true,
      chat: result.chat,
      sessionId: result.sessionId,
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to create multi-agent chat' },
      400
    );
  }
});

app.get('/api/multi-agent/chats', (c) => {
  const teamId = c.req.query('teamId') || undefined;
  return c.json({ ok: true, chats: db.listMultiAgentChats(teamId) });
});

app.get('/api/multi-agent/chats/:chatId', async (c) => {
  const chat = db.getMultiAgentChat(c.req.param('chatId'));
  if (!chat) return c.json({ ok: false, error: 'Multi-agent chat not found' }, 404);
  const team = await getMultiAgentTeam(chat.team_id);
  if (!team) return c.json({ ok: false, error: 'Multi-agent team not found' }, 404);
  return c.json({
    ok: true,
    chat,
    team: toPublicTeam(team),
    agents: [
      {
        agentId: MULTI_AGENT_LEADER_ID,
        name: team.leader.name,
        description: team.leader.description,
        logo: team.leader.logo,
        isLeader: true,
      },
      ...team.members.map((m) => ({
        agentId: m.id,
        name: m.name,
        description: m.description,
        logo: m.logo,
        isLeader: false,
      })),
    ],
  });
});

app.delete('/api/multi-agent/chats/:chatId', async (c) => {
  const chatId = c.req.param('chatId');
  const chat = db.getMultiAgentChat(chatId);
  if (!chat) return c.json({ ok: false, error: 'Multi-agent chat not found' }, 404);
  const team = await getMultiAgentTeam(chat.team_id);
  abortMultiAgentAgent(chatId);
  for (const member of team?.members || []) {
    abortMultiAgentAgent(multiAgentStreamId(chatId, member.id));
  }
  db.deleteSession(chatId);
  return c.json({ ok: true });
});

app.post('/api/multi-agent/chats/:chatId/agents/:agentId/prompt', async (c) => {
  const chatId = c.req.param('chatId');
  const agentId = c.req.param('agentId');
  try {
    const chat = db.getMultiAgentChat(chatId);
    if (!chat) return c.json({ ok: false, error: 'Multi-agent chat not found' }, 404);
    const team = await getMultiAgentTeam(chat.team_id);
    if (!team) return c.json({ ok: false, error: 'Multi-agent team not found' }, 404);
    const agent = resolveMultiAgentAgent(team, agentId);
    if (!agent) return c.json({ ok: false, error: 'Team agent not found' }, 404);

    const body = await c.req.json();
    const prompt = String(body.prompt || '').trim();
    if (!prompt) return c.json({ ok: false, error: 'Prompt is required' }, 400);

    if (body.providerId && body.modelId) {
      db.updateSession(chatId, {
        provider_id: String(body.providerId),
        model_id: String(body.modelId),
      });
    }
    if (body.workspace) {
      db.updateSession(chatId, { workspace: String(body.workspace) });
    }

    const result = await appendMultiAgentUserPrompt({
      chatId,
      agentId,
      prompt,
      attachments: body.attachments,
    });

    if (agent.isLeader) {
      setImmediate(() => {
        runLeaderAgentLoop(chatId, team.id).catch((err) => {
          console.error(`[MultiAgent ${chatId}] Leader loop error:`, err);
        });
      });
    } else {
      setImmediate(() => {
        runMemberAgentLoop(chatId, team.id, agent.agentId).catch((err) => {
          console.error(`[MultiAgent ${chatId}] Member loop error:`, err);
        });
      });
    }

    return c.json({
      ok: true,
      userMessageId: result.userMessageId,
      streamId: result.streamId,
      session: db.getSession(chatId),
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to send prompt' },
      400
    );
  }
});

app.post('/api/multi-agent/chats/:chatId/agents/:agentId/abort', (c) => {
  const streamId = multiAgentStreamId(c.req.param('chatId'), c.req.param('agentId'));
  const aborted = abortMultiAgentAgent(streamId);
  return c.json({ ok: true, aborted });
});

app.get('/api/multi-agent/chats/:chatId/agents/:agentId/stream', async (c) => {
  const chatId = c.req.param('chatId');
  const agentId = c.req.param('agentId');
  const chat = db.getMultiAgentChat(chatId);
  if (!chat) return c.json({ ok: false, error: 'Multi-agent chat not found' }, 404);
  const team = await getMultiAgentTeam(chat.team_id);
  if (!team) return c.json({ ok: false, error: 'Multi-agent team not found' }, 404);
  const agent = resolveMultiAgentAgent(team, agentId);
  if (!agent) return c.json({ ok: false, error: 'Team agent not found' }, 404);

  const streamId = multiAgentStreamId(chatId, agentId);

  return streamSSE(c, async (stream) => {
    const session = db.getSession(chatId);
    const messages = db.getSessionMessages(streamId);
    const activities = db.getSessionToolActivities(streamId);
    const subAgentRuns = db.getSessionSubAgentRuns(streamId).map((r) => ({
      ...r,
      isRunning: isSubAgentRunning(r.id),
    }));
    const todos = db.getSessionTodos(streamId);
    const pendingInteractions = getPendingInteractionsForSession(streamId);
    const creds = session
      ? getProviderRuntimeCredentials(session.provider_id, session.model_id)
      : { contextWindow: 128000 };
    const contextRuns = listContextRunsForSession(chatId, streamId);
    const contextPaused = getPausedTargetsForSession(chatId, streamId);
    const contextState = getActiveContextState(streamId, chatId);
    const storedContext = db.getMultiAgentAgentContext(chatId, agentId);
    const fallbackContextTokens =
      messages.reduce((sum, m) => sum + (m.tokens || 0), 0) +
      estimateTextTokens(
        buildMultiAgentSystemPrompt(
          agent.system_prompt,
          team.name,
          agent.isLeader,
          session?.workspace || ''
        )
      );

    await stream.writeSSE({
      event: 'replay_snapshot',
      data: JSON.stringify({
        session: session
          ? {
              ...session,
              isRunning: isMultiAgentAgentRunning(streamId),
              context_tokens:
                storedContext?.context_tokens ??
                (agentId === MULTI_AGENT_LEADER_ID
                  ? session.context_tokens
                  : fallbackContextTokens),
              contextWindow:
                storedContext?.context_window || creds.contextWindow,
            }
          : null,
        messages,
        activities,
        subAgentRuns,
        todos,
        pendingInteractions,
        contextRuns,
        contextPaused,
        contextState,
        memoryAgent: null,
        multiAgent: {
          chatId,
          teamId: team.id,
          streamId,
          activeAgentId: agent.agentId,
          team: toPublicTeam(team),
          agents: [
            {
              agentId: MULTI_AGENT_LEADER_ID,
              name: team.leader.name,
              description: team.leader.description,
              logo: team.leader.logo,
              isLeader: true,
            },
            ...team.members.map((m) => ({
              agentId: m.id,
              name: m.name,
              description: m.description,
              logo: m.logo,
              isLeader: false,
            })),
          ],
          isRunning: isMultiAgentAgentRunning(streamId),
        },
      }),
    });

    let closed = false;
    const unsubscribe = agentEvents.subscribe(streamId, (evt) => {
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

// ==================== CUSTOM AGENTS (.mythgram/custom-agents) ====================
// Custom agents share the full main-agent runtime (same tools, no sub-agent restrictions);
// the active custom agent only overrides the persona/system prompt and the exposed toolset.
function customAgentToolsList() {
  return getOpenAIToolsList(true).map((def) => ({
    name: def.function.name,
    description: def.function.description || '',
  }));
}

app.get('/api/custom-agents', async (c) => {
  const agents = await listCustomAgents();
  const activeAgentId = getActiveCustomAgentId() || null;
  return c.json({
    ok: true,
    agents,
    activeAgentId,
    activeAgent: agents.find((a) => a.id === activeAgentId) || null,
    tools: customAgentToolsList(),
  });
});

app.get('/api/custom-agents/allowed-tools', (c) => {
  return c.json({ ok: true, tools: customAgentToolsList() });
});

app.post('/api/custom-agents', async (c) => {
  try {
    const body = await c.req.json();
    const created = await createOrUpdateCustomAgent({
      id: body.id ? String(body.id) : undefined,
      name: String(body.name || ''),
      description: String(body.description || ''),
      systemPrompt: String(body.systemPrompt || body.system_prompt || ''),
      tools: Array.isArray(body.tools) ? body.tools.map(String) : undefined,
      logoDataUrl:
        typeof body.logoDataUrl === 'string' && body.logoDataUrl.trim()
          ? body.logoDataUrl
          : undefined,
      useDefaultLogo: Boolean(body.useDefaultLogo),
    });
    const agents = await listCustomAgents();
    return c.json({
      ok: true,
      agent: created,
      agents,
      activeAgentId: getActiveCustomAgentId() || null,
    });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to save custom agent' },
      400
    );
  }
});

app.post('/api/custom-agents/deactivate', async (c) => {
  await setActiveCustomAgent(null);
  return c.json({ ok: true, activeAgentId: null });
});

app.post('/api/custom-agents/:id/activate', async (c) => {
  try {
    const activeAgentId = await setActiveCustomAgent(c.req.param('id'));
    return c.json({ ok: true, activeAgentId });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to activate' }, 400);
  }
});

app.delete('/api/custom-agents/:id', async (c) => {
  const res = await deleteCustomAgent(c.req.param('id'));
  if (!res.deleted) {
    return c.json({ ok: false, error: res.reason || 'Cannot delete custom agent' }, 400);
  }
  const agents = await listCustomAgents();
  return c.json({
    ok: true,
    agents,
    activeAgentId: getActiveCustomAgentId() || null,
  });
});

app.get('/api/custom-agents/:id/logo', async (c) => {
  const logo = await getCustomAgentLogo(c.req.param('id'));
  if (!logo) return c.json({ ok: false, error: 'Logo not found' }, 404);
  return c.body(logo.buffer as any, 200, {
    'Content-Type': logo.contentType,
    'Cache-Control': 'public, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
});

// ==================== AUTOMATION / SCHEDULES (src/cron) ====================
function schedulePublicView(schedule: ScheduleDefinition) {
  const { webhook, ...rest } = schedule;
  return {
    ...rest,
    isRunning: isScheduleRunning(schedule.id),
    webhook: webhook ? webhookPublicView(webhook) : undefined,
    webhook_secret_preview: webhookSecretPreview(schedule),
  };
}

function requestClientIp(c: any): string {
  const forwarded = c.req.header('x-forwarded-for') || '';
  if (forwarded) return forwarded.split(',')[0].trim();
  return c.req.header('x-real-ip') || c.req.header('cf-connecting-ip') || '';
}

function requestHeaders(c: any): Record<string, string> {
  const headers: Record<string, string> = {};
  c.req.raw.headers.forEach((value: string, key: string) => {
    headers[key.toLowerCase()] = value;
  });
  return headers;
}

function requestQuery(c: any): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(c.req.query())) {
    query[key] = String(value);
  }
  return query;
}

app.get('/api/automation', async (c) => {
  const schedules = await listSchedules();
  return c.json({
    ok: true,
    schedules: schedules.map(schedulePublicView),
    engine: getCronEngineStatus(),
  });
});

app.get('/api/automation/timezones', (c) => {
  let systemTimezone = 'UTC';
  try {
    systemTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    // ignore
  }
  return c.json({ ok: true, timezones: getTimezoneList(), systemTimezone });
});

app.post('/api/automation/validate', async (c) => {
  const body = await c.req.json();
  const preview = previewScheduleInput(body);
  return c.json({ ok: true, ...preview });
});

app.get('/api/automation/runs/:runId', async (c) => {
  const run = await getScheduleRun(c.req.param('runId'));
  if (!run) return c.json({ ok: false, error: 'Run not found.' }, 404);
  return c.json({ ok: true, run });
});

app.get('/api/automation/:id', async (c) => {
  const schedule = await getSchedule(c.req.param('id'));
  if (!schedule) return c.json({ ok: false, error: 'Schedule not found.' }, 404);
  return c.json({ ok: true, schedule: schedulePublicView(schedule) });
});

app.post('/api/automation', async (c) => {
  try {
    const body = await c.req.json();
    const created = await createSchedule(body);
    return c.json(
      {
        ok: true,
        schedule: schedulePublicView(created),
        webhook_secret: created.webhook?.secret ?? null,
      },
      201
    );
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to create schedule.' }, 400);
  }
});

app.patch('/api/automation/:id', async (c) => {
  try {
    const body = await c.req.json();
    const updated = await updateSchedule(c.req.param('id'), body);
    return c.json({ ok: true, schedule: schedulePublicView(updated) });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update schedule.' }, 400);
  }
});

app.put('/api/automation/:id', async (c) => {
  try {
    const body = await c.req.json();
    const updated = await updateSchedule(c.req.param('id'), body);
    return c.json({ ok: true, schedule: schedulePublicView(updated) });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update schedule.' }, 400);
  }
});

app.delete('/api/automation/:id', async (c) => {
  const deleted = await deleteSchedule(c.req.param('id'));
  if (!deleted) return c.json({ ok: false, error: 'Schedule not found.' }, 404);
  return c.json({ ok: true });
});

app.post('/api/automation/:id/run', async (c) => {
  try {
    const run = await runScheduleNow(c.req.param('id'));
    const schedule = await getSchedule(c.req.param('id'));
    return c.json({
      ok: true,
      run,
      schedule: schedule ? schedulePublicView(schedule) : null,
    });
  } catch (err: any) {
    const message = err?.message || 'Failed to run schedule.';
    return c.json({ ok: false, error: message }, /already running/i.test(message) ? 409 : 400);
  }
});

app.post('/api/automation/:id/stop', async (c) => {
  const stopped = stopSchedule(c.req.param('id'));
  const schedule = await getSchedule(c.req.param('id'));
  return c.json({
    ok: true,
    stopped,
    schedule: schedule ? schedulePublicView(schedule) : null,
  });
});

app.post('/api/automation/:id/duplicate', async (c) => {
  try {
    const copy = await duplicateSchedule(c.req.param('id'));
    return c.json({ ok: true, schedule: schedulePublicView(copy) }, 201);
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to duplicate schedule.' }, 400);
  }
});

app.post('/api/automation/:id/pause', async (c) => {
  try {
    const schedule = await setScheduleEnabled(c.req.param('id'), false);
    return c.json({ ok: true, schedule: schedulePublicView(schedule) });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to pause schedule.' }, 400);
  }
});

app.post('/api/automation/:id/resume', async (c) => {
  try {
    const schedule = await setScheduleEnabled(c.req.param('id'), true);
    return c.json({ ok: true, schedule: schedulePublicView(schedule) });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to resume schedule.' }, 400);
  }
});

app.get('/api/automation/:id/runs', async (c) => {
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') || 50)));
  const runs = await getScheduleRuns(c.req.param('id'), limit);
  return c.json({ ok: true, runs });
});

app.post('/api/automation/:id/rotate-secret', async (c) => {
  try {
    const rotated = await rotateWebhookCredentials(c.req.param('id'));
    return c.json({
      ok: true,
      schedule: schedulePublicView(rotated.schedule),
      webhook_secret: rotated.secret,
      webhook_token: rotated.token,
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to rotate secret.' }, 400);
  }
});

app.post('/api/automation/:id/test', async (c) => {
  try {
    let payload: unknown = { type: 'test', message: 'Mythgram webhook test event' };
    try {
      const body = await c.req.json();
      if (body && typeof body === 'object' && body.payload !== undefined) {
        payload = body.payload;
      } else if (body && Object.keys(body).length > 0) {
        payload = body;
      }
    } catch {
      // empty body uses the default test payload
    }
    const run = await simulateWebhook(c.req.param('id'), payload);
    return c.json({ ok: true, run });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to test webhook.' }, 400);
  }
});

app.get('/api/cron/status', (c) => {
  return c.json({ ok: true, engine: getCronEngineStatus() });
});

// Public webhook receiver. The unguessable token in the path is the endpoint identity.
const MAX_WEBHOOK_REQUEST_BYTES = 10 * 1024 * 1024;

app.post('/api/cron/webhook/:token', async (c) => {
  const declared = Number(c.req.header('content-length') || 0);
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_REQUEST_BYTES) {
    return c.json({ ok: false, error: 'Payload too large.' }, 413);
  }
  const rawBody = await c.req.text();
  if (Buffer.byteLength(rawBody, 'utf-8') > MAX_WEBHOOK_REQUEST_BYTES) {
    return c.json({ ok: false, error: 'Payload too large.' }, 413);
  }
  const result = await handleWebhookByToken(c.req.param('token'), {
    rawBody,
    headers: requestHeaders(c),
    ip: requestClientIp(c),
    method: 'POST',
    query: requestQuery(c),
  });
  return c.json(result.body, result.statusCode as any);
});

app.get('/api/cron/webhook/:token', async (c) => {
  const result = await handleWebhookByToken(c.req.param('token'), {
    rawBody: '',
    headers: requestHeaders(c),
    ip: requestClientIp(c),
    method: 'GET',
    query: requestQuery(c),
  });
  return c.json(result.body, result.statusCode as any);
});

// ==================== ACP (AGENT CLIENT PROTOCOL) ====================
app.get('/api/acp/settings', async (c) => {
  return c.json(await getAcpSettingsPayload());
});

app.post('/api/acp/settings', async (c) => {
  try {
    const body = await c.req.json();
    if (body.agentMode !== undefined) {
      await setConfiguredAcpAgentId(body.agentMode ? String(body.agentMode) : null);
    }
    return c.json(await getAcpSettingsPayload());
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save ACP settings' }, 400);
  }
});

// ==================== MCP SERVERS (.mythgram/mcp) ====================
function mcpPublicBaseUrl(c: any): string {
  const fromEnv = process.env.MYTHGRAM_PUBLIC_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  return new URL(c.req.url).origin;
}

app.get('/api/mcp/servers', async (c) => {
  const servers = await listMcpServerViews();
  return c.json({ ok: true, servers });
});

app.post('/api/mcp/servers', async (c) => {
  try {
    const body = await c.req.json();
    const name = String(body.name || '').trim();
    const description = String(body.description || '').trim();
    if (!name) return c.json({ ok: false, error: 'Server name is required.' }, 400);
    if (!description) return c.json({ ok: false, error: 'Description is required.' }, 400);
    const kind = body.kind === 'remote' ? 'remote' : 'local';
    const publicBaseUrl = mcpPublicBaseUrl(c);

    if (kind === 'local') {
      let rawConfig = body.configJson ?? body.mcpconfig_json ?? body.config;
      if (typeof rawConfig === 'string') rawConfig = JSON.parse(rawConfig);
      const config = normalizeLocalConfig(rawConfig);
      const { server, state } = await addAndConnectLocal({
        name,
        description,
        config,
        publicBaseUrl,
      });
      await refreshServerCache();
      const view = await mcpManager.toView(server);
      return c.json({ ok: state.status === 'connected', server: view, error: state.error });
    }

    const url = String(body.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return c.json({ ok: false, error: 'A valid http(s) URL is required.' }, 400);
    }
    const authType = body.auth_type === 'oauth' ? 'oauth' : 'no_auth';
    const { server, state } = await addAndConnectRemote({
      name,
      description,
      url,
      authType,
      publicBaseUrl,
    });
    await refreshServerCache();
    const view = await mcpManager.toView(server);
    return c.json({ ok: state.status === 'connected', server: view, error: state.error });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to add MCP server.' }, 400);
  }
});

app.patch('/api/mcp/servers/:id', async (c) => {
  try {
    const id = c.req.param('id');
    const body = await c.req.json();
    const patch: any = {};
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
    if (typeof body.allow_sub_agents === 'boolean') patch.allow_sub_agents = body.allow_sub_agents;
    if (Array.isArray(body.disabled_tools)) patch.disabled_tools = body.disabled_tools.map(String);
    if (typeof body.description === 'string') patch.description = body.description;
    const updated = await updateMcpServer(id, patch);
    if (!updated.enabled) mcpManager.disconnect(id);
    const view = await mcpManager.toView(updated);
    return c.json({ ok: true, server: view });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update MCP server.' }, 400);
  }
});

app.delete('/api/mcp/servers/:id', async (c) => {
  const id = c.req.param('id');
  const deleted = await mcpManager.remove(id);
  await refreshServerCache();
  const servers = await listMcpServerViews();
  return c.json({ ok: deleted, servers });
});

app.post('/api/mcp/servers/:id/connect', async (c) => {
  try {
    const id = c.req.param('id');
    const state = await mcpManager.reconnect(id, mcpPublicBaseUrl(c));
    const server = await mcpManager.listViews().then((v) => v.find((s) => s.id === id));
    return c.json({
      ok: state.status === 'connected',
      status: state.status,
      error: state.error,
      authorization_url: state.authorizationUrl,
      server,
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to connect MCP server.' }, 400);
  }
});

app.post('/api/mcp/servers/:id/disconnect', async (c) => {
  const id = c.req.param('id');
  mcpManager.disconnect(id);
  const server = (await mcpManager.listViews()).find((s) => s.id === id);
  return c.json({ ok: true, server });
});

app.get('/api/mcp/oauth/callback', async (c) => {
  const webuiBase = (process.env.MYTHGRAM_WEBUI_URL || 'http://localhost:2000').replace(/\/+$/, '');
  const serverId = c.req.query('serverId') || '';
  const code = c.req.query('code') || '';
  const error = c.req.query('error');
  if (error) {
    return c.redirect(`${webuiBase}/mcp?oauth=error&reason=${encodeURIComponent(error)}`);
  }
  try {
    await mcpManager.finishOAuth(serverId, code);
    return c.redirect(`${webuiBase}/mcp?oauth=success`);
  } catch (err: any) {
    return c.redirect(
      `${webuiBase}/mcp?oauth=error&reason=${encodeURIComponent(err?.message || 'oauth_failed')}`
    );
  }
});

// ==================== APPLICATION CONNECTORS (Composio) ====================
app.get('/api/connectors/settings', async (c) => {
  const settings = await getConnectorSettings();
  return c.json({ ok: true, settings });
});

app.post('/api/connectors/settings', async (c) => {
  try {
    const body = await c.req.json();
    const settings = await updateConnectorSettings({
      api_key: typeof body.api_key === 'string' ? body.api_key : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      allow_sub_agents:
        typeof body.allow_sub_agents === 'boolean' ? body.allow_sub_agents : undefined,
    });
    return c.json({ ok: true, settings });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save connector settings.' }, 400);
  }
});

app.get('/api/connectors', async (c) => {
  const settings = await getConnectorSettings();
  if (!settings.configured) {
    return c.json({ ok: false, configured: false, settings, connectors: [] });
  }
  try {
    const connectors = await listConnectorViews({
      search: c.req.query('search') || undefined,
      force: c.req.query('force') === '1',
    });
    return c.json({ ok: true, configured: true, settings, connectors });
  } catch (err: any) {
    return c.json(
      { ok: false, configured: true, settings, connectors: [], error: err?.message || 'Failed to load connectors.' },
      400
    );
  }
});

app.post('/api/connectors/:slug/connect', async (c) => {
  try {
    const link = await startConnectorConnection(c.req.param('slug'));
    return c.json({ ok: true, ...link });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to start connection.' }, 400);
  }
});

app.get('/api/connectors/:slug/status', async (c) => {
  try {
    const status = await checkConnectorConnection(c.req.param('slug'));
    return c.json({ ok: true, ...status });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to read status.' }, 400);
  }
});

app.post('/api/connectors/:slug/disconnect', async (c) => {
  const removed = await disconnectConnector(c.req.param('slug'));
  return c.json({ ok: true, removed });
});

// ==================== SKILLS (.mythgram/skills) ====================
app.get('/api/skills', async (c) => {
  const skills = await listSkills();
  return c.json({ ok: true, skills });
});

app.get('/api/skills/:name', async (c) => {
  const name = c.req.param('name');
  const detail = await getSkillDetail(name);
  if (!detail) return c.json({ error: 'Skill not found' }, 404);
  return c.json({ ok: true, ...detail });
});

app.post('/api/skills', async (c) => {
  try {
    const body = await c.req.json();
    const skill = await createOrUpdateManualSkill({
      name: String(body.name || ''),
      description: String(body.description || ''),
      skillMdContent: String(body.skillMdContent || body.skill_md || ''),
      subfolders: Array.isArray(body.subfolders) ? body.subfolders : [],
      extraFiles: Array.isArray(body.extraFiles) ? body.extraFiles : [],
    });
    const skills = await listSkills();
    return c.json({ ok: true, skill, skills });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save skill' }, 400);
  }
});

app.delete('/api/skills/:name', async (c) => {
  const name = c.req.param('name');
  const deleted = await deleteSkill(name);
  const skills = await listSkills();
  return c.json({ ok: deleted, skills });
});

// ==================== CHECKPOINTS (.mythgram/checkpoints) ====================
app.get('/api/checkpoints', async (c) => {
  const [checkpoints, backups] = await Promise.all([listCheckpoints(), listBackups()]);
  const paths = getDataDir();
  return c.json({
    ok: true,
    checkpoints_dir: paths.checkpointsDir,
    backups_dir: paths.checkpointsBackupDir,
    workspace: getDefaultWorkspace(),
    checkpoints,
    backups,
  });
});

app.post('/api/checkpoints', async (c) => {
  try {
    const body = await c.req.json();
    const checkpoint = await createCheckpoint({
      workspace: String(body.workspace || getDefaultWorkspace()),
      name: body.name ? String(body.name) : undefined,
      description: body.description ? String(body.description) : undefined,
    });
    const checkpoints = await listCheckpoints();
    return c.json({ ok: true, checkpoint, checkpoints });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to create checkpoint' },
      400
    );
  }
});

app.get('/api/checkpoints/backups', async (c) => {
  const backups = await listBackups();
  return c.json({ ok: true, backups_dir: getDataDir().checkpointsBackupDir, backups });
});

app.get('/api/checkpoints/backups/:file/download', async (c) => {
  const fileName = c.req.param('file');
  const backup = (await listBackups()).find((item) => item.file === fileName);
  if (!backup) return c.json({ ok: false, error: 'Backup not found' }, 404);
  const buf = await fs.readFile(backup.file_path);
  return new Response(buf, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(backup.file)}"`,
    },
  });
});

app.post('/api/checkpoints/backups/:file/restore', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const result = await restoreBackup({
      workspace: String(body.workspace || getDefaultWorkspace()),
      backupFile: c.req.param('file'),
    });
    return c.json({ ok: true, result });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to restore backup' }, 400);
  }
});

app.delete('/api/checkpoints/backups/:file', async (c) => {
  try {
    const deleted = await deleteBackup(c.req.param('file'));
    const backups = await listBackups();
    return c.json({ ok: deleted, backups });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to delete backup' }, 400);
  }
});

app.get('/api/checkpoints/:id/download', async (c) => {
  const checkpoint = await getCheckpoint(c.req.param('id'));
  if (!checkpoint) return c.json({ ok: false, error: 'Checkpoint not found' }, 404);
  const buf = await fs.readFile(checkpoint.file_path);
  return new Response(buf, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(checkpoint.file)}"`,
    },
  });
});

app.post('/api/checkpoints/:id/restore', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const result = await restoreCheckpoint({
      workspace: String(body.workspace || getDefaultWorkspace()),
      checkpointId: c.req.param('id'),
    });
    const [checkpoints, backups] = await Promise.all([listCheckpoints(), listBackups()]);
    return c.json({ ok: true, result, checkpoints, backups });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to restore checkpoint' }, 400);
  }
});

app.patch('/api/checkpoints/:id', async (c) => {
  try {
    const body = await c.req.json();
    const checkpoint = await updateCheckpoint(c.req.param('id'), {
      name: body.name !== undefined ? String(body.name) : undefined,
      description:
        body.description !== undefined ? String(body.description) : undefined,
    });
    if (!checkpoint) return c.json({ ok: false, error: 'Checkpoint not found' }, 404);
    const checkpoints = await listCheckpoints();
    return c.json({ ok: true, checkpoint, checkpoints });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update checkpoint' }, 400);
  }
});

app.delete('/api/checkpoints/:id', async (c) => {
  const deleted = await deleteCheckpoint(c.req.param('id'));
  const checkpoints = await listCheckpoints();
  return c.json({ ok: deleted, checkpoints });
});

// ==================== MEMORY (.mythgram/memory) ====================
app.get('/api/memory', async (c) => {
  const entries = await listMemoryEntries();
  return c.json({ ok: true, memory_dir: getDataDir().memoryDir, entries });
});

app.get('/api/memory/:id', async (c) => {
  const detail = await getMemoryEntry(c.req.param('id'));
  if (!detail) return c.json({ ok: false, error: 'Memory file not found' }, 404);
  return c.json({ ok: true, ...detail });
});

app.post('/api/memory', async (c) => {
  try {
    const body = await c.req.json();
    const entry = await createMemoryEntry({
      name: String(body.name || ''),
      description: body.description ? String(body.description) : '',
      content: body.content ? String(body.content) : undefined,
      send_on_request: body.send_on_request !== false,
      file: body.file ? String(body.file) : undefined,
    });
    return c.json({ ok: true, entry, entries: await listMemoryEntries() });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to create memory file' }, 400);
  }
});

app.put('/api/memory/:id', async (c) => {
  try {
    const body = await c.req.json();
    const entry = await updateMemoryEntry(c.req.param('id'), {
      name: body.name !== undefined ? String(body.name) : undefined,
      description: body.description !== undefined ? String(body.description) : undefined,
      send_on_request:
        body.send_on_request !== undefined ? Boolean(body.send_on_request) : undefined,
      content: body.content !== undefined ? String(body.content) : undefined,
    });
    if (!entry) return c.json({ ok: false, error: 'Memory file not found' }, 404);
    return c.json({ ok: true, entry, entries: await listMemoryEntries() });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update memory file' }, 400);
  }
});

app.delete('/api/memory/:id', async (c) => {
  try {
    const deleted = await deleteMemoryEntry(c.req.param('id'));
    return c.json({ ok: deleted, entries: await listMemoryEntries() });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to delete memory file' }, 400);
  }
});

app.post('/api/memory/restore', async (c) => {
  const entries = await restoreDefaultMemoryFiles();
  return c.json({ ok: true, entries });
});

// ==================== MEMORY AGENT (background self-evolution) ====================
app.get('/api/memory-agent/settings', (c) => {
  return c.json({
    ok: true,
    settings: getMemoryAgentSettings(),
    limits: getMemoryAgentSettingsLimits(),
  });
});

app.post('/api/memory-agent/settings', async (c) => {
  try {
    const body = await c.req.json();
    const settings = updateMemoryAgentSettings(body || {});
    return c.json({ ok: true, settings, limits: getMemoryAgentSettingsLimits() });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to update memory agent settings' },
      400
    );
  }
});

app.get('/api/sessions/:id/memory-agent', (c) => {
  const id = c.req.param('id');
  if (!db.getSession(id)) return c.json({ error: 'Session not found' }, 404);
  return c.json({ ok: true, ...getMemoryAgentSessionView(id) });
});

app.post('/api/sessions/:id/memory-agent/run', (c) => {
  const id = c.req.param('id');
  if (!db.getSession(id)) return c.json({ error: 'Session not found' }, 404);
  if (!getMemoryAgentSettings().enabled) {
    return c.json(
      { ok: false, error: 'Memory agent is disabled in Settings → Memory.' },
      400
    );
  }
  if (getMemoryAgentSessionView(id).running) {
    return c.json(
      { ok: false, error: 'A memory build is already running for this session.' },
      409
    );
  }
  setImmediate(() => {
    void runMemoryAgentForSession(id, 'manual').catch((err) => {
      console.error(`[MemoryAgent] Manual build failed for session ${id}:`, err);
    });
  });
  return c.json({ ok: true, started: true, timing: getMemoryAgentTiming(id) });
});

app.post('/api/sessions/:id/memory-agent/stop-timing', (c) => {
  const id = c.req.param('id');
  if (!db.getSession(id)) return c.json({ error: 'Session not found' }, 404);
  return c.json({ ok: true, timing: stopMemoryAgentTiming(id) });
});

app.post('/api/sessions/:id/memory-agent/abort', (c) => {
  const id = c.req.param('id');
  let aborted = false;
  for (const run of db.listMemoryAgentRuns(id, 10)) {
    if (run.status === 'running') {
      aborted = abortMemoryAgentRun(run.id) || aborted;
    }
  }
  return c.json({ ok: true, aborted });
});

app.get('/api/memory-agent/runs/:runId', (c) => {
  const detail = getMemoryAgentRunDetail(c.req.param('runId'));
  if (!detail) return c.json({ error: 'Memory agent run not found' }, 404);
  return c.json({ ok: true, ...detail });
});

app.get('/api/sessions/:id/memory-agent/stream', (c) => {
  const sessionId = c.req.param('id');

  return streamSSE(c, async (stream) => {
    const view = getMemoryAgentSessionView(sessionId);
    const runningRun = view.runs.find((run) => run.status === 'running' && run.isRunning);
    const activeRun = runningRun ? getMemoryAgentRunDetail(runningRun.id) : null;

    await stream.writeSSE({
      event: 'memory_agent_snapshot',
      data: JSON.stringify({ sessionId, ...view, activeRun }),
    });

    let closed = false;
    const unsubscribe = memoryAgentEvents.subscribe(sessionId, (evt) => {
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

// ==================== KNOWLEDGE (.mythgram/knowledge) ====================
app.get('/api/knowledge', async (c) => {
  const entries = await listKnowledgeEntries();
  return c.json({ ok: true, knowledge_dir: getDataDir().knowledgeDir, entries });
});

app.get('/api/knowledge/:id', async (c) => {
  const detail = await getKnowledgeEntry(c.req.param('id'));
  if (!detail) return c.json({ ok: false, error: 'Knowledge file not found' }, 404);
  return c.json({ ok: true, ...detail });
});

app.post('/api/knowledge', async (c) => {
  try {
    const body = await c.req.json();
    const type = String(body.type || 'text');
    const description = body.description ? String(body.description) : '';

    if (type === 'docs') {
      const entry = await createKnowledgeFromDocs({
        url: String(body.url || ''),
        name: body.name ? String(body.name) : undefined,
        description,
      });
      return c.json({ ok: true, created: [entry], entries: await listKnowledgeEntries() });
    }

    if (type === 'curl') {
      const entry = await createKnowledgeFromCurl({
        curlCommand: String(body.curlCommand || ''),
        name: body.name ? String(body.name) : undefined,
        description,
      });
      return c.json({ ok: true, created: [entry], entries: await listKnowledgeEntries() });
    }

    if (type === 'upload') {
      const rawPaths = Array.isArray(body.paths) ? body.paths : body.path ? [body.path] : [];
      const paths = rawPaths.map((p: unknown) => String(p)).filter(Boolean);
      if (paths.length === 0) {
        return c.json({ ok: false, error: 'No uploaded file or folder path provided.' }, 400);
      }
      const created = [];
      for (const targetPath of paths) {
        const entries = await createKnowledgeFromPath({ targetPath, description });
        created.push(...entries);
      }
      return c.json({ ok: true, created, entries: await listKnowledgeEntries() });
    }

    const entry = await createKnowledgeFromText({
      name: String(body.name || ''),
      description,
      content: String(body.content || ''),
    });
    return c.json({ ok: true, created: [entry], entries: await listKnowledgeEntries() });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to create knowledge file' }, 400);
  }
});

app.put('/api/knowledge/:id', async (c) => {
  try {
    const body = await c.req.json();
    const entry = await updateKnowledgeEntry(c.req.param('id'), {
      name: body.name !== undefined ? String(body.name) : undefined,
      description: body.description !== undefined ? String(body.description) : undefined,
      content: body.content !== undefined ? String(body.content) : undefined,
    });
    if (!entry) return c.json({ ok: false, error: 'Knowledge file not found' }, 404);
    return c.json({ ok: true, entry, entries: await listKnowledgeEntries() });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to update knowledge file' }, 400);
  }
});

app.delete('/api/knowledge/:id', async (c) => {
  const deleted = await deleteKnowledgeEntry(c.req.param('id'));
  return c.json({ ok: deleted, entries: await listKnowledgeEntries() });
});

// ==================== WEB SEARCH & SCRAPER SETTINGS ====================
app.get('/api/web-search/settings', async (c) => {
  const settings = await getMaskedWebSearchSettings();
  return c.json({ ok: true, ...settings });
});

app.post('/api/web-search/settings', async (c) => {
  try {
    const body = await c.req.json();
    await updateWebSearchSettings({
      provider: body.provider,
      scraper_provider: body.scraper_provider,
      api_keys: body.api_keys,
      firecrawl_api_key: body.firecrawl_api_key,
    });
    const settings = await getMaskedWebSearchSettings();
    return c.json({ ok: true, ...settings });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Failed to save web search settings' }, 400);
  }
});

app.post('/api/web-search/test', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const query = String(body.query || 'mythgram ai agent').trim();
    const kind = String(body.kind || 'web');
    if (kind === 'image') {
      const result = await imageSearch(query, { maxResults: 4, timeoutMs: 60_000 });
      return c.json({ ok: true, kind, ...result });
    }
    const result = await webSearch(query, { maxResults: 4, timeoutMs: 60_000 });
    return c.json({ ok: true, kind: 'web', ...result });
  } catch (err: any) {
    return c.json({ ok: false, error: err?.message || 'Search test failed' }, 400);
  }
});

// ==================== LOCAL TTS (.mythgram/tts) ====================
app.get('/api/tts/status', async (c) => {
  const status = await getLocalTtsStatus();
  const settings = await getTtsSettings();
  return c.json({ ok: true, ...status, settings });
});

app.get('/api/tts/settings', async (c) => {
  const settings = await getTtsSettings();
  return c.json({ ok: true, settings });
});

app.post('/api/tts/settings', async (c) => {
  try {
    const body = await c.req.json();
    const settings = await updateTtsSettings({
      base_url: body.base_url ?? body.baseUrl,
    });
    const status = await getLocalTtsStatus();
    return c.json({ ok: true, settings, ...status });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to save TTS settings' },
      400
    );
  }
});

app.post('/api/tts/start', async (c) => {
  try {
    const status = await startLocalTtsService();
    return c.json({ ok: true, ...status });
  } catch (err: any) {
    return c.json(
      { ok: false, error: err?.message || 'Failed to start Local TTS service' },
      400
    );
  }
});

app.post('/api/tts/stop', (c) => {
  const status = stopLocalTtsService();
  return c.json({ ok: true, ...status });
});

app.post('/api/tts/logs/clear', async (c) => {
  clearLocalTtsLogs();
  const status = await getLocalTtsStatus();
  return c.json({ ok: true, ...status });
});

// ==================== SLIDES (SQLite) ====================
function parseSlideProjectRow(row: any) {
  let slides: SlideItem[] = [];
  try {
    slides = JSON.parse(row.slides_json);
  } catch {
    slides = [];
  }
  return {
    id: row.id,
    name: row.name,
    session_id: row.session_id,
    slides_count: slides.length,
    slides,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

app.get('/api/slides', (c) => {
  const sessionId = c.req.query('sessionId');
  const projects = db
    .listSlideProjects(sessionId || undefined)
    .map(parseSlideProjectRow);
  return c.json({ ok: true, projects });
});

app.get('/api/slides/:id', (c) => {
  const id = c.req.param('id');
  const row = db.getSlideProject(id);
  if (!row) return c.json({ error: 'Slide project not found' }, 404);
  return c.json({ ok: true, project: parseSlideProjectRow(row) });
});

app.put('/api/slides/:id', async (c) => {
  const id = c.req.param('id');
  const row = db.getSlideProject(id);
  if (!row) return c.json({ error: 'Slide project not found' }, 404);
  const body = await c.req.json();
  const parsed = parseSlideProjectRow(row);
  const updated = db.upsertSlideProject({
    id,
    name: body.name ? String(body.name) : parsed.name,
    sessionId: parsed.session_id,
    slides: Array.isArray(body.slides) ? body.slides : parsed.slides,
  });
  return c.json({ ok: true, project: parseSlideProjectRow(updated) });
});

app.delete('/api/slides/:id', (c) => {
  const id = c.req.param('id');
  const deleted = db.deleteSlideProject(id);
  return c.json({ ok: deleted });
});

// ==================== UPLOADS (.mythgram/uploads) ====================
app.post('/api/uploads', async (c) => {
  const paths = getDataDir();
  const body = await c.req.parseBody({ all: true });
  const rawFiles = body['files'];
  const fileArray = Array.isArray(rawFiles) ? rawFiles : rawFiles ? [rawFiles] : [];
  const relativePathsRaw = body['relativePaths'];
  const relPaths = Array.isArray(relativePathsRaw)
    ? relativePathsRaw.map(String)
    : relativePathsRaw
    ? [String(relativePathsRaw)]
    : [];

  const batchFolder = path.join(paths.uploadsDir, `batch_${Date.now()}`);
  await fs.mkdir(batchFolder, { recursive: true });

  const saved: { name: string; path: string; size: number; type: string }[] = [];

  for (let i = 0; i < fileArray.length; i++) {
    const item = fileArray[i];
    if (item && typeof item === 'object' && 'arrayBuffer' in item) {
      const f = item as File;
      const relName = relPaths[i] || f.name || `upload_${i}`;
      const safeRel = relName.replace(/^(\.\.(\/|\\|$))+/, '');
      const destPath = path.join(batchFolder, safeRel);
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      const buf = Buffer.from(await f.arrayBuffer());
      await fs.writeFile(destPath, buf);
      saved.push({
        name: relName,
        path: destPath,
        size: buf.length,
        type: f.type || 'application/octet-stream',
      });
    }
  }

  return c.json({
    ok: true,
    uploadsDir: batchFolder,
    files: saved,
  });
});

// ==================== SESSIONS & CHAT ====================
app.get('/api/sessions', (c) => {
  const sessions = db.listSessions().map((s) => ({
    ...s,
    isRunning: isSessionRunning(s.id),
  }));
  return c.json({ sessions });
});

app.post('/api/sessions/new-id', (c) => {
  return c.json({ sessionId: generate30DigitSessionId() });
});

app.get('/api/sessions/:id', (c) => {
  const id = c.req.param('id');
  const session = db.getSession(id);
  if (!session) {
    return c.json({ error: 'Session not found' }, 404);
  }
  const messages = db.getSessionMessages(id);
  const activities = db.getSessionToolActivities(id);
  const subAgentRuns = db.getSessionSubAgentRuns(id).map((r) => ({
    ...r,
    isRunning: isSubAgentRunning(r.id),
  }));
  const todos = db.getSessionTodos(id);
  const pendingInteractions = getPendingInteractionsForSession(id);
  const creds = getProviderRuntimeCredentials(session.provider_id, session.model_id);
  const contextRuns = listContextRunsForSession(id);
  const contextPaused = getPausedTargetsForSession(id);
  const contextState = getActiveContextState(id, id);

  return c.json({
    session: {
      ...session,
      isRunning: isSessionRunning(id),
      contextWindow: creds.contextWindow,
    },
    messages,
    activities,
    subAgentRuns,
    todos,
    pendingInteractions,
    contextRuns,
    contextPaused,
    contextState,
    memoryAgent: getMemoryAgentSessionView(id),
  });
});

app.get('/api/sessions/:id/todos', (c) => {
  const id = c.req.param('id');
  return c.json({ ok: true, todos: db.getSessionTodos(id) });
});

app.post('/api/sessions/:id/interactive-response', async (c) => {
  const body = await c.req.json();
  const promptId = String(body.promptId || body.toolCallId || '');
  if (!promptId) {
    return c.json({ error: 'promptId is required' }, 400);
  }
  const resolved = resolveUserInteraction(promptId, body.response);
  return c.json({ ok: true, resolved });
});

app.delete('/api/sessions/:id', (c) => {
  const id = c.req.param('id');
  const timing = getMemoryAgentTiming(id);
  const wasRunning =
    timing.running || db.listMemoryAgentRuns(id, 1000).some((run) => run.status === 'running');
  abortSessionRun(id);
  stopMemoryAgentForSession(id);
  db.deleteSession(id);
  return c.json({
    ok: true,
    memoryAgent: {
      wasRunning,
      wasPending: timing.pending,
      message: wasRunning
        ? 'Memory Agent was running for this chat and has been stopped because the chat was deleted.'
        : null,
    },
  });
});

app.post('/api/sessions/:id/prompt', async (c) => {
  const id = c.req.param('id');
  const body = await c.req.json();
  const result = await submitUserPromptToSession({
    sessionId: id,
    prompt: String(body.prompt || ''),
    workspace: body.workspace,
    providerId: body.providerId,
    modelId: body.modelId,
    attachments: body.attachments,
  });

  return c.json({
    ok: true,
    session: result.session,
    userMessageId: result.userMessageId,
  });
});

app.post('/api/sessions/:id/abort', (c) => {
  const id = c.req.param('id');
  const aborted = abortSessionRun(id);
  return c.json({ ok: true, aborted });
});

/**
 * Live SSE stream endpoint for a session.
 * Immediately replays current state (including any in-progress RAM-buffered streaming message,
 * tool activities, sub-agent runs, todos, and pending interactive prompts) so browser refresh
 * seamlessly continues streaming without losing a token.
 */
app.get('/api/sessions/:id/stream', (c) => {
  const sessionId = c.req.param('id');

  return streamSSE(c, async (stream) => {
    const session = db.getSession(sessionId);
    const messages = db.getSessionMessages(sessionId);
    const activities = db.getSessionToolActivities(sessionId);
    const subAgentRuns = db.getSessionSubAgentRuns(sessionId).map((r) => ({
      ...r,
      isRunning: isSubAgentRunning(r.id),
    }));
    const todos = db.getSessionTodos(sessionId);
    const pendingInteractions = getPendingInteractionsForSession(sessionId);
    const creds = session
      ? getProviderRuntimeCredentials(session.provider_id, session.model_id)
      : { contextWindow: 128000 };
    const multiAgentChat = db.getMultiAgentChat(sessionId);
    const contextTargetId = multiAgentChat ? sessionId : undefined;
    const contextRuns = listContextRunsForSession(sessionId, contextTargetId);
    const contextPaused = getPausedTargetsForSession(sessionId, contextTargetId);
    const contextState = getActiveContextState(sessionId, sessionId);

    // 1. Replay current state snapshot immediately upon connect / refresh
    await stream.writeSSE({
      event: 'replay_snapshot',
      data: JSON.stringify({
        session: session
          ? {
              ...session,
              isRunning: isSessionRunning(sessionId),
              contextWindow: creds.contextWindow,
            }
          : null,
        messages,
        activities,
        subAgentRuns,
        todos,
        pendingInteractions,
        contextRuns,
        contextPaused,
        contextState,
        memoryAgent: getMemoryAgentSessionView(sessionId),
      }),
    });

    // 2. Subscribe to live events from the background agent loop
    let closed = false;
    const unsubscribe = agentEvents.subscribe(sessionId, (evt) => {
      if (closed) return;
      stream
        .writeSSE({
          event: evt.type,
          data: JSON.stringify(evt),
        })
        .catch(() => {
          closed = true;
        });
    });

    stream.onAbort(() => {
      closed = true;
      unsubscribe();
    });

    // Keep SSE connection alive with periodic heartbeats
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

const PORT = Number(process.env.PORT || 1000);

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
    hostname: '0.0.0.0',
  },
  (info) => {
    console.log(`[Mythgram Backend] Listening on http://0.0.0.0:${info.port}`);
    console.log(`[Mythgram Datadir] ${getDataDir().dataDir}`);
  }
);

// Attach WebSocket server on `/api/terminal/ws` for xterm.js interactive local terminal
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  if (url.pathname === '/api/terminal/ws') {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  } else {
    socket.destroy();
  }
});

wss.on('connection', (ws, request) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const cwd = url.searchParams.get('cwd') || getDefaultWorkspace();

  const term = new InteractiveTerminalSession(cwd, (output) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'output', data: output }));
    }
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'input' && typeof msg.data === 'string') {
        term.write(msg.data);
      }
    } catch {
      term.write(raw.toString());
    }
  });

  ws.on('close', () => {
    term.kill();
  });
});
