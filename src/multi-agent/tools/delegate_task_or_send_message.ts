import { z } from 'zod';
import { MythgramTool } from '../../tools/types.js';
import { delegate } from '../engine.js';

export const delegateTaskOrSendMessageSchema = z
  .object({
    messages: z
      .array(
        z
          .object({
            agent_id: z
              .string()
              .min(1)
              .describe(
                'The exact ID of the team member agent that should receive this message.'
              ),
            message: z
              .string()
              .min(1)
              .describe(
                'The message to send to the team member. For task assignments, include all necessary context, requirements, constraints, and expected results so the team member can work independently. Can also be a question, instruction, update, feedback, or clarification.'
              ),
          })
          .strict()
      )
      .min(1)
      .describe(
        'A list of messages to send to team members. Each message can contain a task, instruction, question, update, feedback, clarification request, or general communication.'
      ),
  })
  .strict();

export const delegateTaskOrSendMessageTool: MythgramTool<
  typeof delegateTaskOrSendMessageSchema
> = {
  name: 'delegate_task_or_send_message',
  description:
    'Delegate tasks or communicate with one or more team members in your multi-agent team. Use this tool whenever you need to send a task, instruction, question, update, feedback, additional context, clarification, or general message to a team member. You can communicate with multiple team members in a single call. For task delegation, provide a clear, complete, and self-contained message containing the objective, relevant context, requirements, constraints, and expected result. Select the most appropriate team member based on their specialization and capabilities. Independent tasks can be assigned to multiple team members simultaneously for parallel execution. Do not assign dependent tasks simultaneously unless the required dependencies or results are already available. This tool can also be used for normal agent-to-agent communication, such as asking questions, requesting clarification, sharing information, providing feedback, sending updates, or continuing a conversation. Always use the exact agent ID of the intended team member. Each team member receives the provided message and can respond with the requested information or the result of the assigned task.',
  schema: delegateTaskOrSendMessageSchema,
  execute: async (args, context) => {
    const ma = context.multiAgent;
    if (!ma) {
      throw new Error(
        'delegate_task_or_send_message is only available inside a multi-agent team.'
      );
    }
    if (ma.agentRole !== 'leader') {
      throw new Error(
        'Only the team leader can delegate tasks with delegate_task_or_send_message.'
      );
    }

    const { results } = delegate(
      ma.teamId,
      ma.agentId,
      args.messages.map((m) => ({ agentId: m.agent_id, message: m.message }))
    );

    return {
      success: true,
      team_id: ma.teamId,
      delivered_count: results.filter((r) => r.status === 'now').length,
      queued_count: results.filter((r) => r.status === 'queued').length,
      failed_count: results.filter((r) => r.status === 'failed').length,
      results: results.map((r) => ({
        agent_id: r.agent_id,
        agent_name: r.agent_name,
        status: r.status,
        reason: r.reason,
      })),
      note: 'Members that were idle received the message and started working immediately. Members that were busy have the message queued in their inbox and will receive it as their next input.',
    };
  },
};