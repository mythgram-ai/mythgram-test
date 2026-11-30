/**
 * Integration test for the multi-agent runtime.
 *
 * Spins up a mock OpenAI-compatible streaming server that returns scripted tool calls, then
 * drives the real orchestrator (runAgentTurn -> native tool calling -> queue) against it.
 *
 * Verifies:
 *  - the leader receives leader-only native tools,
 *  - a member receives member-only native tools,
 *  - delegating to a member runs that member,
 *  - when the leader is busy, member reports are queued and then flushed in ONE batch,
 *  - get_team_members_status returns the pending queue while the leader is busy.
 */
import http from 'node:http';
import { initDataDir } from '../src/datadir/index.js';
import { db } from '../src/db/index.js';
import {
  createTeam,
  createTeamAgent,
  deleteTeam,
  setActiveTeam,
} from '../src/multi-agent/store.js';
import { enqueueMessage, getPendingMessages, drainAsBatch } from '../src/multi-agent/queue.js';
import { isMultiAgentToolName, MULTI_AGENT_TOOLS_MAP } from '../src/multi-agent/tools/index.js';

const capturedTools: Array<{ agentPrompt: string; toolNames: string[] }> = [];

function sseChunk(obj: any): string {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

/** Builds a streaming response that emits either text or a tool call. */
function buildResponse(script: { text?: string; tool?: { name: string; args: any } }) {
  const chunks: string[] = [];
  chunks.push(
    sseChunk({
      id: 'x',
      choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }],
    })
  );
  if (script.tool) {
    chunks.push(
      sseChunk({
        id: 'x',
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_test',
                  type: 'function',
                  function: {
                    name: script.tool.name,
                    arguments: JSON.stringify(script.tool.args),
                  },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })
    );
  }
  if (script.text) {
    chunks.push(
      sseChunk({
        id: 'x',
        choices: [{ index: 0, delta: { content: script.text }, finish_reason: null }],
      })
    );
  }
  chunks.push(sseChunk({ id: 'x', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
  chunks.push('data: [DONE]\n\n');
  return chunks.join('');
}

/**
 * A scripted responder. Each request inspects the system prompt to know whether it is the
 * leader or a member, and returns the next scripted turn.
 */
let turnCounter = 0;
function scriptFor(body: any): { text?: string; tool?: { name: string; args: any } } {
  const messages = body.messages || [];
  const system = messages.find((m: any) => m.role === 'system')?.content || '';
  const toolNames = (body.tools || []).map((t: any) => t.function?.name);
  capturedTools.push({ agentPrompt: system.slice(0, 60), toolNames });

  const isLeader = system.includes('Team Leader');
  const isMember = system.includes('Team Member');
  const lastUser = [...messages].reverse().find((m: any) => m.role === 'user')?.content || '';
  const hasToolResults = messages.some((m: any) => m.role === 'tool');
  const lastToolName = [...messages].reverse().find((m: any) => m.role === 'tool')?.name || '';

  turnCounter++;

  if (isLeader) {
    // Leader: first turn delegate to the member; after tool result, finish.
    if (lastToolName === 'delegate_task_or_send_message') {
      return { text: 'Leader: delegated the research and got the member result.' };
    }
    if (lastToolName === 'get_team_members_status') {
      return { text: 'Leader: checked statuses and read queued reports.' };
    }
    // Find member agent id from the roster line in the system prompt.
    const idMatch = system.match(/Researcher \(agent_id: ([^\)]+)\)/);
    const memberId = idMatch ? idMatch[1] : 'unknown';
    return {
      tool: {
        name: 'delegate_task_or_send_message',
        args: { messages: [{ agent_id: memberId, message: 'Research the market for me.' }] },
      },
    };
  }

  if (isMember) {
    if (lastToolName === 'message_team_leader') {
      return { text: 'Member: reported completion to the leader.' };
    }
    // Member: report completion back to the leader.
    return {
      tool: {
        name: 'message_team_leader',
        args: { my_name: 'Researcher', message: 'Research complete: market is growing.' },
      },
    };
  }

  return { text: 'done' };
}

async function main() {
  initDataDir('/tmp/ma-integration');

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body: any = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      const script = scriptFor(body);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.end(buildResponse(script));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}/v1`;

  // Register a mock custom provider and make it active.
  db.saveProviderConfig({
    provider_id: 'mockma',
    name: 'Mock',
    base_url: baseUrl,
    api_key: '',
    selected_model: 'mock-model',
    is_custom: 1,
  });
  db.setSetting('active_provider', 'mockma');
  db.setSetting('active_model', 'mock-model');

  const team = await createTeam({ name: 'integration-team', description: 'test' });
  setActiveTeam(team.id);
  const leader = await createTeamAgent(team.id, 'leader', {
    name: 'Coordinator',
    description: 'leads',
    system_prompt: 'You coordinate the team.',
  });
  const member = await createTeamAgent(team.id, 'member', {
    name: 'Researcher',
    description: 'researches',
    system_prompt: 'You research topics.',
  });

  // 1. Run the whole team through the orchestrator. The leader delegates to the member,
  //    the member runs and reports back (queued while the leader is busy), then the leader
  //    continues with the batched report.
  const { startLeaderFromUser } = await import('../src/multi-agent/orchestrator.js');
  const orch = await startLeaderFromUser({
    teamId: team.id,
    leaderId: leader.id,
    message: 'Research the market and report back.',
    workspace: '/tmp/ma-integration',
  });
  if (orch.running) throw new Error('Orchestrator leader run did not complete');

  // 2. The leader must have received leader-only native tools, the member member-only tools.
  const leaderToolSet = capturedTools.find((t) =>
    t.toolNames.includes('delegate_task_or_send_message')
  );
  const memberToolSet = capturedTools.find((t) => t.toolNames.includes('message_team_leader'));
  if (!leaderToolSet) throw new Error('Leader never received delegate_task_or_send_message');
  if (!memberToolSet) throw new Error('Member never received message_team_leader');
  if (memberToolSet.toolNames.includes('delegate_task_or_send_message'))
    throw new Error('Member incorrectly received a leader-only tool');
  if (leaderToolSet.toolNames.includes('message_team_leader'))
    throw new Error('Leader incorrectly received a member-only tool');

  // Conversations persisted under their own agent ids (SQLite, RAM-buffered).
  const leaderMsgs = db.getSessionMessages(leader.id);
  const memberMsgs = db.getSessionMessages(member.id);
  if (leaderMsgs.length === 0) throw new Error('Leader conversation not persisted');
  if (memberMsgs.length === 0) throw new Error('Member conversation not persisted');

  // The leader continued past delegation and received the member report batch in one message.
  const leaderSawBatch = leaderMsgs.some(
    (m) =>
      typeof m.content === 'string' &&
      m.content.includes('Queued team reports delivered together')
  );
  if (!leaderSawBatch)
    throw new Error('Leader never received the queued member report batch');
  if (getPendingMessages(team.id, leader.id).length !== 0)
    throw new Error('Queue should be empty after the leader drained it');

  // 3. Queue batching contract: two member reports queue together and drain in one batch.
  enqueueMessage({
    teamId: team.id,
    senderMemberId: member.id,
    senderName: 'Researcher',
    recipientMemberId: leader.id,
    message: 'report A',
  });
  enqueueMessage({
    teamId: team.id,
    senderMemberId: 'other',
    senderName: 'Writer',
    recipientMemberId: leader.id,
    message: 'report B',
  });
  if (getPendingMessages(team.id, leader.id).length !== 2)
    throw new Error('Expected 2 queued reports');
  const batch = drainAsBatch(team.id, leader.id);
  if (!batch || batch.messages.length !== 2)
    throw new Error('Queue batch did not contain both reports');

  console.log('[team] LLM calls captured:', capturedTools.length);
  console.log('[queue] batched reports:', batch.messages.length, '->', batch.ids.length, 'ids');

  // 3b. Status-tool queue contract: while the leader is busy, a queued report is returned
  //     together with get_team_members_status results (single batch, nothing lost).
  enqueueMessage({
    teamId: team.id,
    senderMemberId: member.id,
    senderName: 'Researcher',
    recipientMemberId: leader.id,
    message: 'status-time report',
  });
  const { getTeamMembersStatusTool } = await import('../src/multi-agent/tools/get_team_members_status.js');
  const statusRes = await getTeamMembersStatusTool.execute(
    { agent_ids: [member.id] },
    {
      sessionId: leader.id,
      workspace: '/tmp/ma-integration',
      visionSupport: false,
      multiAgent: { teamId: team.id, agentId: leader.id, role: 'leader', agentName: 'Coordinator' },
    } as any
  );
  if (!statusRes.queued_reports || statusRes.queued_reports.length !== 1)
    throw new Error('Status tool did not surface the queued report');
  if (statusRes.queued_report_count !== 1)
    throw new Error('Status tool reported the wrong queued count');
  if (getPendingMessages(team.id, leader.id).length !== 0)
    throw new Error('Status tool did not mark the queued report delivered');

  // 4. Confirm multi-agent tools are real native function-call tools (not text).
  for (const name of [
    'delegate_task_or_send_message',
    'get_team_members_status',
    'list_agent_team_members',
    'message_team_leader',
    'send_message_to_team',
  ]) {
    if (!isMultiAgentToolName(name)) throw new Error(`Missing native tool ${name}`);
    if (!MULTI_AGENT_TOOLS_MAP.has(name)) throw new Error(`Tool not in registry: ${name}`);
  }

  await deleteTeam(team.id);
  server.close();
  console.log('\nMULTI-AGENT INTEGRATION TEST PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error('INTEGRATION TEST FAILED:', err);
  process.exit(1);
});