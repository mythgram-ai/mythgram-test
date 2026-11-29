import assert from 'node:assert/strict';
import { db, MessageRow } from '../../db/index.js';
import {
  buildMemoryTranscript,
  computeMemoryAgentRemainingMs,
  getMemoryAgentSettings,
  getMemoryAgentTiming,
  noteUserInput,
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

  // Disable the agent for the timing assertions so no real 15-minute timer is armed.
  const rawSettings = db.getSetting('memory_agent_settings', '');
  db.setSetting('memory_agent_settings', JSON.stringify({ enabled: false }));
  try {
    assert.equal(getMemoryAgentSettings().enabled, false);

    const sessionId = `mem_agent_test_${Date.now()}`;
    noteUserInput(sessionId);
    const timing = getMemoryAgentTiming(sessionId);
    assert.equal(timing.enabled, false);
    assert.equal(timing.pending, true);
    assert.ok(timing.lastInputAt && timing.lastInputAt > 0);
    assert.equal(
      timing.nextRunAt,
      timing.lastInputAt! + MEMORY_AGENT_INTERVAL_MS,
      'next run must be exactly one interval after the latest user input'
    );
    assert.equal(timing.running, false);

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
