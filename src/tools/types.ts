import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import path from 'node:path';

export interface MultiAgentToolHandlers {
  handOffToMember: (args: {
    member_name: string;
    task: string;
    wait_for_output?: boolean;
  }) => Promise<any>;
  handOffToLeader: (args: { task: string; wait_for_output?: boolean }) => Promise<any>;
  listTeamMembers: () => Promise<any>;
  readMemberOutput: (args: { run_id: string }) => Promise<any>;
}

export interface ToolContext {
  sessionId: string;
  /** Present only when a multi-agent leader/member runs the tool. */
  multiAgent?: MultiAgentToolHandlers;
  toolCallId?: string;
  activityId?: string;
  workspace: string;
  visionSupport: boolean;
  isSubAgent?: boolean;
  signal?: AbortSignal;
  onVisionAttachment?: (attachment: {
    type: 'image';
    mimeType: string;
    dataUrl: string;
    filePath: string;
  }) => void;
  onUiAction?: (action: {
    action:
      | 'open_browser'
      | 'open_artifact'
      | 'open_slides'
      | 'open_sub_agent'
      | 'todos_updated';
    data: any;
  }) => void;
}

export interface MythgramTool<TSchema extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  schema: TSchema;
  execute: (args: z.infer<TSchema>, context: ToolContext) => Promise<any>;
}

/**
 * Converts a MythgramTool (Zod schema) into OpenAI native function-calling tool schema.
 */
export function toOpenAIToolDefinition(tool: MythgramTool<any>): {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
} {
  const rawJsonSchema: any = zodToJsonSchema(tool.schema, {
    // jsonSchema7 keeps optional fields out of `required`. The openAi target turns every
    // optional field into a required nullable one, which contradicts the tool contracts.
    target: 'jsonSchema7',
    $refStrategy: 'none',
  });
  const { $schema, ...parameters } = rawJsonSchema;
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters,
    },
  };
}

/**
 * Validates that a path is an absolute path (supports POSIX `/` and Windows `C:\`).
 */
export function assertAbsolutePath(inputPath: string, paramName: string = 'file_path'): string {
  if (!inputPath || typeof inputPath !== 'string') {
    throw new Error(`${paramName} is required and must be a non-empty string.`);
  }
  if (!path.isAbsolute(inputPath)) {
    throw new Error(`${paramName} must be an absolute path (received "${inputPath}").`);
  }
  return path.normalize(inputPath);
}
