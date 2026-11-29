import assert from 'node:assert/strict';
import { db, MessageRow } from '../../db/index.js';
import {
  buildMemoryTranscript,
  computeMemoryAgentRemainingMs,
  getMemoryAgentSettings,
  getMemoryAgentSettingsLimits,
  getMemoryAgentTiming,
  noteUserInput,
  runMemoryAgentForSession,
  stopMemoryAgentForSession,
  stopMemoryAgentTiming,
  updateMemoryAgentSettings,
  MEMORY_AGENT_INTERVAL_MS,
} from './index.js';

export async function testMemoryAgentSystem() {
  // Countdown math: every user input schedules a full interval, overdue timers fire immediately.
  assert.equal(computeMemoryAgentRemainingMs(null), null);
  const now = 1_000_000;
  assert.equal(computeMemoryAgentRemainingMs(now, now), MEMORY_AGENT_INTERVAL_MS);
  assert.equal(
    computeMemoryAgentRemainingMs(now, now + MEMORY_AGENT_INTERVAL_MS),
    0
  );
  assert.equal(
    computeMemoryAgentRemainingMs(now, now + MEMORY_AGENT_INTERVAL_MS + 5000),
    0
  );
  assert.equal(
    computeMemoryAgentRemainingMs(now, now, 7 * 60 * 1000),
    7 * 60 * 1000,
    'custom intervals must be honored'
  );

  const limits = getMemoryAgentSettingsLimits();
  assert.equal(limits.minMinutes, 1);
  assert.equal(limits.maxMinutes, 1440);
  assert.equal(limits.defaultMinutes, 15);

  // The transcript must contain the main agent context but never the system prompt.
  const rows: MessageRow[] = [
    {
      id: 'm1',
      session_id: 's',
      role: 'system',
      content: 'SECRET_SYSTEM_PROMPT_MARKER',
      created_at: 1,
    },
    { id: 'm2', session_id: 's', role: 'user', content: 'Hello memory agent', created_at: 2 },
    {
      id: 'm3',
      session_id: 's',
      role: 'assistant',
      content: 'Working on it',
      tool_calls: JSON.stringify([
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'file_write', arguments: '{"file_path":"/tmp/x"}' },
        },
      ]),
      created_at: 3,
    },
    {
      id: 'm4',
      session_id: 's',
      role: 'tool',
      name: 'file_write',
      tool_call_id: 'call_1',
      content: '{"success":true}',
      created_at: 4,
    },
  ];

  const transcript = buildMemoryTranscript(rows);
  assert.ok(transcript.includes('Hello memory agent'));
  assert.ok(transcript.includes('[ASSISTANT]'));
  assert.ok(transcript.includes('[TOOL RESULT:file_write]'));
  assert.ok(transcript.includes('file_write'));
  assert.ok(
    !transcript.includes('SECRET_SYSTEM_PROMPT_MARKER'),
    'system prompt must be filtered out of the memory transcript'
  );

  // Disable the agent for the timing assertions so no real timer is armed.
  const rawSettings = db.getSetting('memory_agent_settings', '');
  db.setSetting(
    'memory_agent_settings',
    JSON.stringify({ enabled: false, intervalMinutes: 7 })
  );
  try {
    const loaded = getMemoryAgentSettings();
    assert.equal(loaded.enabled, false);
    assert.equal(loaded.intervalMinutes, 7);

    const sessionId = `mem_agent_test_${Date.now()}`;
    noteUserInput(sessionId);
    const timing = getMemoryAgentTiming(sessionId);
    assert.equal(timing.enabled, false);
    assert.equal(timing.pending, true);
    assert.equal(timing.intervalMs, 7 * 60 * 1000);
    assert.ok(timing.lastInputAt && timing.lastInputAt > 0);
    assert.equal(
      timing.nextRunAt,
      timing.lastInputAt! + 7 * 60 * 1000,
      'next run must be exactly one configured interval after the latest user input'
    );
    assert.equal(timing.running, false);

    // Stopping the timer cancels the countdown and leaves the session idle until new input.
    const stopped = stopMemoryAgentTiming(sessionId);
    assert.equal(stopped.pending, false);
    assert.equal(stopped.lastInputAt, null);
    assert.equal(stopped.nextRunAt, null);
    assert.equal(getMemoryAgentTiming(sessionId).pending, false);

    // A new user message restarts the countdown after it was stopped.
    noteUserInput(sessionId);
    const restarted = getMemoryAgentTiming(sessionId);
    assert.equal(restarted.pending, true);
    assert.ok(restarted.lastInputAt && restarted.lastInputAt > 0);
    assert.equal(restarted.nextRunAt, restarted.lastInputAt! + 7 * 60 * 1000);
    stopMemoryAgentTiming(sessionId);

    // Deleting a chat cancels its countdown and prevents a new build.
    noteUserInput(sessionId);
    stopMemoryAgentForSession(sessionId);
    const afterDelete = getMemoryAgentTiming(sessionId);
    assert.equal(afterDelete.pending, false);
    assert.equal(afterDelete.lastInputAt, null);
    assert.equal(afterDelete.nextRunAt, null);
    assert.equal(
      await runMemoryAgentForSession(`deleted_${Date.now()}`, 'manual'),
      null,
      'a deleted chat must not start a memory build'
    );

    // Invalid intervals are rejected without changing persisted settings.
    const beforeInvalid = getMemoryAgentSettings();
    assert.throws(
      () => updateMemoryAgentSettings({ intervalMinutes: 0 }),
      /between 1 and 1440/
    );
    assert.throws(
      () => updateMemoryAgentSettings({ intervalMinutes: 1441 }),
      /between 1 and 1440/
    );
    assert.throws(
      () => updateMemoryAgentSettings({ intervalMinutes: 'abc' }),
      /between 1 and 1440/
    );
    assert.throws(
      () => updateMemoryAgentSettings({ intervalMinutes: 7.5 }),
      /between 1 and 1440/
    );
    assert.deepEqual(getMemoryAgentSettings(), beforeInvalid);

    // Valid updates persist and immediately affect timing calculations.
    const updated = updateMemoryAgentSettings({ enabled: false, intervalMinutes: 9 });
    assert.equal(updated.intervalMinutes, 9);
    assert.equal(getMemoryAgentSettings().intervalMinutes, 9);
    assert.equal(getMemoryAgentTiming(sessionId).intervalMs, 9 * 60 * 1000);

    db.setSetting(`memory_agent_pending_${sessionId}`, '0');
    db.setSetting(`memory_agent_last_input_${sessionId}`, '0');
  } finally {
    db.setSetting(
      'memory_agent_settings',
      rawSettings || JSON.stringify({ enabled: true })
    );
  }

  // Memory-agent runs live in SQLite like sub-agent runs and are cascaded on session delete.
  const runSessionId = `mem_agent_test_session_${Date.now()}`;
  const runId = `mem_agent_test_run_${Date.now()}`;
  const nowMs = Date.now();
  db.createSession({
    id: runSessionId,
    title: 'Memory Agent Test',
    workspace: '/tmp',
    provider_id: 'test',
    model_id: 'test',
    status: 'idle',
    context_tokens: 0,
    created_at: nowMs,
    updated_at: nowMs,
  });
  db.upsertMemoryAgentRun({
    id: runId,
    session_id: runSessionId,
    status: 'running',
    trigger: 'manual',
    context_message_count: 2,
    files_updated: '["MEMORY.md"]',
    reasoning: 'test reasoning',
    final_output: '',
    error: null,
    started_at: nowMs,
    completed_at: null,
    created_at: nowMs,
    updated_at: nowMs,
  });

  assert.equal(db.getMemoryAgentRun(runId)?.status, 'running');
  assert.ok(
    db.listMemoryAgentRuns(runSessionId).some((run) => run.id === runId),
    'memory agent run must be listed for its session'
  );

  db.deleteSession(runSessionId);
  assert.equal(db.getMemoryAgentRun(runId), null, 'runs must be cascaded on session delete');
}
