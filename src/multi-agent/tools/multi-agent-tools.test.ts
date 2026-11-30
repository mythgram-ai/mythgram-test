import assert from 'node:assert/strict';
import { db } from '../../db/index.js';
import { createTeam, deleteTeam, getTeam, createTeamAgent } from '../store.js';
import { enqueueMessage, getPendingMessages, drainAsBatch, formatQueuedBatch } from '../queue.js';
import { getMultiAgentToolDefinitions, getMultiAgentToolNames } from './index.js';
import { listAgentTeamMembersTool } from './list_agent_team_members.js';
import { getTeamMembersStatusTool } from './get_team_members_status.js';
import { delegateTaskOrSendMessageTool } from './delegate_task_or_send_message.js';
import { messageTeamLeaderTool } from './message_team_leader.js';
import { sendMessageToTeamTool } from './send_message_to_team.js';
import { setAgentToAgentEnabledGlobally } from '../store.js';
import type { ToolContext } from '../../tools/types.js';

/**
 * Tests the multi-agent tool registry: schema conversion to native OpenAI function tools,
 * the role-scoped exposure of tools, the queue batching contract, and validation guards.
 */
export async function testMultiAgentTools() {
  const team = await createTeam({
    name: 'qa-tool-team',
    description: 'team used by automated tests',
  });
  const leader = await createTeamAgent(team.id, 'leader', {
    name: 'Foreman',
    description: 'coordinates work',
    system_prompt: 'You are the foreman.',
  });
  const memberA = await createTeamAgent(team.id, 'member', {
    name: 'Writer',
    description: 'writes docs',
    system_prompt: 'You write docs.',
  });
  const memberB = await createTeamAgent(team.id, 'member', {
    name: 'Tester',
    description: 'runs tests',
    system_prompt: 'You run tests.',
  });

  const baseCtx: ToolContext = {
    sessionId: leader.id,
    workspace: process.cwd(),
    visionSupport: false,
  };

  try {
    // 1. Leader receives leader-only tools (not member-only), and vice versa.
    const leaderToolNames = getMultiAgentToolNames('leader', team.id, false);
    assert.ok(leaderToolNames.includes('delegate_task_or_send_message'));
    assert.ok(leaderToolNames.includes('get_team_members_status'));
    assert.ok(leaderToolNames.includes('list_agent_team_members'));
    assert.ok(!leaderToolNames.includes('message_team_leader'));

    const memberToolNames = getMultiAgentToolNames('member', team.id, false);
    assert.ok(memberToolNames.includes('message_team_leader'));
    assert.ok(memberToolNames.includes('list_agent_team_members'));
    assert.ok(!memberToolNames.includes('delegate_task_or_send_message'));
    assert.ok(!memberToolNames.includes('get_team_members_status'));

    // 2. Agent-to-agent tool only appears when globally enabled AND team opts in.
    assert.ok(!memberToolNames.includes('send_message_to_team'));
    const defsNoA2A = getMultiAgentToolDefinitions('leader', team.id, false);
    assert.ok(!defsNoA2A.some((d) => d.function.name === 'send_message_to_team'));

    // 3. Definitions are real native OpenAI function tools (type: function + parameters).
    const leaderDefs = getMultiAgentToolDefinitions('leader', team.id, false);
    for (const def of leaderDefs) {
      assert.equal(def.type, 'function');
      assert.equal(typeof def.function.name, 'string');
      assert.equal(typeof def.function.description, 'string');
      assert.equal(def.function.parameters.type, 'object');
    }

    const delegateDef = leaderDefs.find(
      (d) => d.function.name === 'delegate_task_or_send_message'
    )!;
    assert.ok(
      (delegateDef.function.parameters as any).properties.messages,
      'delegate tool must expose a messages array parameter'
    );

    // 4. list_agent_team_members returns the roster WITHOUT system prompts.
    const listRes = await listAgentTeamMembersTool.execute(
      {},
      { ...baseCtx, multiAgent: { teamId: team.id, agentId: leader.id, role: 'leader', agentName: 'Foreman' } } as any
    );
    assert.equal(listRes.success, true);
    assert.equal(listRes.members.length, 3);
    for (const m of listRes.members) {
      assert.ok(m.agent_id && m.name && m.role);
      assert.equal('system_prompt' in m, false, 'roster must not leak system prompts');
    }

    // 5. get_team_members_status validates IDs and reports unknown ones as not found.
    const statusRes = await getTeamMembersStatusTool.execute(
      { agent_ids: [memberA.id, 'does-not-exist'] },
      { ...baseCtx, multiAgent: { teamId: team.id, agentId: leader.id, role: 'leader', agentName: 'Foreman' } } as any
    );
    assert.equal(statusRes.success, true);
    assert.equal(statusRes.statuses[0].found, true);
    assert.equal(statusRes.statuses[1].found, false);

    // 6. Role guards: leader tools reject members, member tools reject leaders.
    await assert.rejects(
      delegateTaskOrSendMessageTool.execute(
        { messages: [{ agent_id: memberA.id, message: 'do it' }] },
        { ...baseCtx, multiAgent: { teamId: team.id, agentId: memberA.id, role: 'member', agentName: 'Writer' } } as any
      ),
      /only available to the team leader/
    );
    await assert.rejects(
      messageTeamLeaderTool.execute(
        { my_name: 'Foreman', message: 'hi' },
        { ...baseCtx, multiAgent: { teamId: team.id, agentId: leader.id, role: 'leader', agentName: 'Foreman' } } as any
      ),
      /only available to team members/
    );

    // 7. send_message_to_team is blocked when a2a is disabled.
    setAgentToAgentEnabledGlobally(false);
    await assert.rejects(
      sendMessageToTeamTool.execute(
        { recipients: [{ agent_id: memberB.id, message: 'hello' }] },
        { ...baseCtx, multiAgent: { teamId: team.id, agentId: leader.id, role: 'leader', agentName: 'Foreman' } } as any
      ),
      /Agent-to-agent communication is disabled/
    );

    // 8. Queue batching: multiple reports are drained together in one batch.
    const q1 = enqueueMessage({
      teamId: team.id,
      senderMemberId: memberA.id,
      senderName: 'Writer',
      recipientMemberId: leader.id,
      message: 'writer done',
    });
    const q2 = enqueueMessage({
      teamId: team.id,
      senderMemberId: memberB.id,
      senderName: 'Tester',
      recipientMemberId: leader.id,
      message: 'tester done',
    });
    assert.ok(q1.id && q2.id);

    const pending = getPendingMessages(team.id, leader.id);
    assert.equal(pending.length, 2);
    const batch = drainAsBatch(team.id, leader.id)!;
    assert.equal(batch.messages.length, 2);
    assert.ok(batch.text.includes('writer done') && batch.text.includes('tester done'));
    // Drained messages are no longer pending.
    assert.equal(getPendingMessages(team.id, leader.id).length, 0);

    const formatted = formatQueuedBatch(pending);
    assert.ok(formatted.includes('2 message(s)'));

    // 9. Member IDs (not leader) are the only valid delegate targets.
    const before = getPendingMessages(team.id, leader.id).length;
    const delegateRes = await delegateTaskOrSendMessageTool.execute(
      {
        messages: [
          { agent_id: leader.id, message: 'self' },
          { agent_id: memberA.id, message: 'only test unknown path' },
        ],
      },
      { ...baseCtx, multiAgent: { teamId: team.id, agentId: leader.id, role: 'leader', agentName: 'Foreman' } } as any
    );
    // Leader is rejected as a target (must be a member).
    assert.equal(delegateRes.results[0].ok, false);
    assert.equal(getPendingMessages(team.id, leader.id).length, before);

    // Team is intact after all validation paths.
    const stillThere = getTeam(team.id);
    assert.ok(stillThere);
    assert.equal(stillThere!.members.length, 2);
    assert.ok(db.getAgentTeam(team.id));
  } finally {
    setAgentToAgentEnabledGlobally(false);
    await deleteTeam(team.id);
  }
}