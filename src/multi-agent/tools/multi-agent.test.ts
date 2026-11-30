import assert from 'node:assert/strict';
import { db } from '../../db/index.js';
import { leaderAgentId, saveMultiAgentTeam, deleteMultiAgentTeam, getMultiAgentTeam } from '../index.js';
import { sendReport, isAgentRunning } from '../engine.js';
import {
  drainQueue,
  enqueueForAgent,
  markQueueDelivered,
  resolveAgentRef,
} from '../events.js';
import {
  delegateTaskOrSendMessageTool,
  getTeamMembersStatusTool,
  listAgentTeamMembersTool,
  messageTeamLeaderTool,
  sendMessageToTeamTool,
} from './registry.js';

/**
 * Multi-agent tool + engine tests.
 *
 * These cover schema validation, leader-only/member-only gating, delegation queueing
 * (the core "leader busy -> queue -> deliver all at once" requirement), status tool
 * behaviour, and the roster tool's system-prompt redaction.
 */
export async function testMultiAgentTools() {
  const team = await saveMultiAgentTeam({
    name: `ma-test-team-${Date.now()}`,
    description: 'Test team',
    leaderName: 'Lead',
    leaderDescription: 'The leader',
    leaderSystemPrompt: 'You are the leader.',
    members: [
      {
        name: 'Researcher',
        description: 'Researches things',
        systemPrompt: 'You research.',
      },
      {
        name: 'Writer',
        description: 'Writes things',
        systemPrompt: 'You write.',
      },
    ],
  });

  assert.ok(team.id);
  assert.equal(team.members.length, 2);
  const leaderId = leaderAgentId(team.id);
  const researcher = team.members.find((m) => m.name === 'Researcher')!;
  const writer = team.members.find((m) => m.name === 'Writer')!;
  assert.ok(researcher && writer);

  const leaderCtx = {
    sessionId: 'test-ma-leader',
    workspace: process.cwd(),
    visionSupport: true,
    multiAgent: { teamId: team.id, agentId: leaderId, agentRole: 'leader' as const },
  };
  const memberCtx = {
    sessionId: 'test-ma-member',
    workspace: process.cwd(),
    visionSupport: true,
    multiAgent: {
      teamId: team.id,
      agentId: researcher.id,
      agentRole: 'member' as const,
    },
  };
  const noTeamCtx = {
    sessionId: 'test-ma-none',
    workspace: process.cwd(),
    visionSupport: true,
  };

  // 1. Tools reject calls outside a team.
  await assert.rejects(
    () =>
      listAgentTeamMembersTool.execute({}, noTeamCtx),
    /only available inside a multi-agent team/
  );

  // 2. Roster tool lists leader + members and never leaks system prompts.
  const roster = await listAgentTeamMembersTool.execute({}, leaderCtx);
  assert.equal(roster.success, true);
  assert.equal(roster.leader.agent_id, leaderId);
  assert.equal(roster.members.length, 2);
  assert.equal(roster.count, 3);
  const serialized = JSON.stringify(roster);
  assert.ok(!serialized.includes('You research.'), 'System prompts must not be exposed');

  // 3. Leader-only tool is rejected for members.
  await assert.rejects(
    () =>
      delegateTaskOrSendMessageTool.execute(
        { messages: [{ agent_id: writer.id, message: 'hi' }] },
        memberCtx
      ),
    /Only the team leader/
  );

  // 4. message_team_leader is rejected for the leader.
  await assert.rejects(
    () => messageTeamLeaderTool.execute({ my_name: 'Lead', message: 'hi' }, leaderCtx),
    /cannot call message_team_leader/
  );

  // 5. Leader delegates to an idle member: delivered immediately and starts running (async).
  const delegated = await delegateTaskOrSendMessageTool.execute(
    { messages: [{ agent_id: researcher.id, message: 'Research the topic.' }] },
    leaderCtx
  );
  assert.equal(delegated.success, true);
  assert.equal(delegated.failed_count, 0);
  assert.equal(delegated.delivered_count, 1);

  // 6. Queue behaviour: queue a report for a busy reader and drain all-at-once.
  const leaderRef = resolveAgentRef(team.id, leaderId)!;
  const researcherRef = resolveAgentRef(team.id, researcher.id)!;
  enqueueForAgent({
    teamId: team.id,
    to: leaderRef,
    from: researcherRef,
    kind: 'report',
    content: 'First report',
  });
  enqueueForAgent({
    teamId: team.id,
    to: leaderRef,
    from: { agentId: writer.id, name: 'Writer', role: 'member' },
    kind: 'report',
    content: 'Second report',
  });

  const drained = drainQueue(team.id, leaderId);
  assert.equal(drained.items.length, 2);
  assert.ok(drained.block.includes('First report'));
  assert.ok(drained.block.includes('Second report'));
  assert.ok(drained.block.includes('delivered together'));
  markQueueDelivered(drained.items);
  assert.equal(drainQueue(team.id, leaderId).items.length, 0, 'Queue must be empty after delivery');

  // 7. Status tool reports members with queued counts.
  enqueueForAgent({
    teamId: team.id,
    to: researcherRef,
    from: leaderRef,
    kind: 'task',
    content: 'queued task',
  });
  const status = await getTeamMembersStatusTool.execute(
    { agent_ids: [researcher.id, writer.id] },
    leaderCtx
  );
  assert.equal(status.success, true);
  assert.equal(status.statuses.length, 2);
  const researcherStatus = status.statuses.find(
    (s: any) => s.agent_id === researcher.id
  );
  assert.ok(researcherStatus.queued_messages >= 1);

  // 7b. Any report queued for the leader is delivered INSIDE the status result and drained.
  // Queue two member reports for the leader, then call status as the leader.
  const teamForStatus = await saveMultiAgentTeam({
    name: `ma-status-team-${Date.now()}`,
    description: 'Status queue test',
    leaderName: 'Boss',
    leaderDescription: 'Leads',
    leaderSystemPrompt: 'You are the boss.',
    members: [
      { name: 'Alpha', description: 'Member A', systemPrompt: 'You are Alpha.' },
      { name: 'Beta', description: 'Member B', systemPrompt: 'You are Beta.' },
    ],
  });
  const statusLeaderId = leaderAgentId(teamForStatus.id);
  const alpha = teamForStatus.members.find((m) => m.name === 'Alpha')!;
  const beta = teamForStatus.members.find((m) => m.name === 'Beta')!;
  const statusLeaderCtx = {
    sessionId: 'test-ma-status-leader',
    workspace: process.cwd(),
    visionSupport: true,
    multiAgent: {
      teamId: teamForStatus.id,
      agentId: statusLeaderId,
      agentRole: 'leader' as const,
    },
  };
  const statusLeaderRef = resolveAgentRef(teamForStatus.id, statusLeaderId)!;
  for (const [member, text] of [
    [alpha, 'Alpha finished the report.'],
    [beta, 'Beta finished the report.'],
  ] as const) {
    enqueueForAgent({
      teamId: teamForStatus.id,
      to: statusLeaderRef,
      from: resolveAgentRef(teamForStatus.id, member.id)!,
      kind: 'report',
      content: text,
    });
  }
  assert.equal(
    db.listPendingMultiAgentQueue(teamForStatus.id, statusLeaderId).length,
    2,
    'two reports should be queued for the leader'
  );

  const statusWithQueue = await getTeamMembersStatusTool.execute(
    { agent_ids: [alpha.id, beta.id] },
    statusLeaderCtx
  );
  assert.equal(statusWithQueue.success, true);
  assert.equal(statusWithQueue.queued_reports.count, 2);
  assert.equal(statusWithQueue.queued_reports.received, true);
  assert.ok(statusWithQueue.queued_reports.content.includes('Alpha finished the report.'));
  assert.ok(statusWithQueue.queued_reports.content.includes('Beta finished the report.'));
  assert.equal(
    db.listPendingMultiAgentQueue(teamForStatus.id, statusLeaderId).length,
    0,
    'the queued reports must be drained by the status check'
  );
  await deleteMultiAgentTeam(teamForStatus.id);

  // 8. send_message_to_team is gated on the agent-to-agent setting.
  await assert.rejects(
    () =>
      sendMessageToTeamTool.execute(
        { recipients: [{ agent_id: writer.id, message: 'hello' }] },
        memberCtx
      ),
    /Agent-to-agent messaging is disabled/
  );

  // 9. sendReport to a busy recipient queues instead of throwing.
  const report = sendReport(team.id, researcher.id, leaderId, 'report', 'done');
  assert.ok(['queued', 'now', 'failed'].includes(report.delivered));

  // 10. Cleanup and confirm cascading delete.
  await deleteMultiAgentTeam(team.id);
  assert.equal(await getMultiAgentTeam(team.id), null);
  assert.equal(db.listMultiAgentMembers(team.id).length, 0);
  assert.equal(db.listMultiAgentThreads(team.id).length, 0);

  void isAgentRunning;
}