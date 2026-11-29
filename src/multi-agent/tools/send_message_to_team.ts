import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { resolveAgentRef } from '../events.js';
import { sendReport } from '../engine.js';
import { getMultiAgentSettings } from '../index.js';

export const sendMessageToTeamSchema = z
  .object({
    recipients: z
      .array(
        z
          .object({
            agent_id: z
              .string()
              .min(1)
              .describe('The exact unique ID of the target agent team member.'),
            message: z
              .string()
              .min(1)
              .describe(
                'The message to send to this agent. It may contain a new task, instruction, question, request for clarification, feedback, context, update, follow-up, coordination request, or any other agent-to-agent communication.'
              ),
          })
          .strict()
      )
      .min(1)
      .describe(
        'The list of agent team members that should receive messages. Each recipient is identified by their exact agent ID and can receive an independent message.'
      ),
  })
  .strict();

export const sendMessageToTeamTool: MythgramTool<typeof sendMessageToTeamSchema> = {
  name: 'send_message_to_team',
  description:
    'Send messages to one or more agent team members using their exact agent IDs. Use this tool when you need to communicate with existing team members. Messages can be used to assign new tasks, provide instructions, ask questions, request clarification, share information or context, give feedback, send updates, continue an existing discussion, coordinate work, delegate responsibilities, change priorities, request progress reports, or have general agent-to-agent communication. Multiple team members can receive messages in a single tool call.',
  schema: sendMessageToTeamSchema,
  execute: async (args, context) => {
    const ma = context.multiAgent;
    if (!ma) {
      throw new Error('send_message_to_team is only available inside a multi-agent team.');
    }
    if (!getMultiAgentSettings().agentToAgent) {
      throw new Error(
        'Agent-to-agent messaging is disabled. Enable it in Settings → Multi-Agent to let agents message each other with send_message_to_team.'
      );
    }

    const from = resolveAgentRef(ma.teamId, ma.agentId);
    if (!from) throw new Error('Sending agent not found.');

    const results = args.recipients.map((recipient) => {
      const to = resolveAgentRef(ma.teamId, recipient.agent_id);
      if (!to) {
        return {
          agent_id: recipient.agent_id,
          agent_name: recipient.agent_id,
          status: 'failed' as const,
          reason: 'Unknown agent_id in this team.',
        };
      }
      if (to.agentId === ma.agentId) {
        return {
          agent_id: to.agentId,
          agent_name: to.name,
          status: 'failed' as const,
          reason: 'You cannot send a message to yourself.',
        };
      }
      const res = sendReport(ma.teamId, ma.agentId, to.agentId, 'peer', recipient.message);
      return {
        agent_id: to.agentId,
        agent_name: to.name,
        status: res.delivered,
        reason: res.reason,
      };
    });

    return {
      success: true,
      team_id: ma.teamId,
      delivered_count: results.filter((r) => r.status === 'now').length,
      queued_count: results.filter((r) => r.status === 'queued').length,
      failed_count: results.filter((r) => r.status === 'failed').length,
      results,
      note: 'Messages sent to a busy agent are queued in its inbox and delivered as its next input.',
    };
  },
};