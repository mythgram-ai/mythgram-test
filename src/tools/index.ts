import { MythgramTool, ToolContext, toOpenAIToolDefinition } from './types.js';
import { fileWriteTool } from './file_write/file_write.js';
import { fileReadTool } from './file_read/file_read.js';
import { fileListTool } from './file_list/file_list.js';
import { readDirectoryTool } from './read_directory/read_directory.js';
import { grepTool } from './grep/grep.js';
import { astgrepTool } from './astgrep/astgrep.js';
import { globTool } from './glob/glob.js';
import { lspTool } from './lsp/lsp.js';
import { strReplaceTool } from './str_replace/str_replace.js';
import { applyPatchTool } from './apply_patch/apply_patch.js';
import { readImageTool } from './read_image/read_image.js';
import { scanQrCodeTool } from './scan_qr_code/scan_qr_code.js';
import { fetchTextFromImageTool } from './fetch_text_from_image/fetch_text_from_image.js';
import { archiveFilesTool } from './archive_files/archive_files.js';
import { extractArchiveTool } from './extract_archive/extract_archive.js';
import { shallTool } from './shall_tool/shall_tool.js';
import { waitTool } from './wait/wait.js';
import { saveArtifactsTool } from './save_artifacts/save_artifacts.js';
import { listArtifactsTool } from './list_artifacts/list_artifacts.js';
import { showArtifactToUserTool } from './show_artifact_to_user/show_artifact_to_user.js';
import { attachFilesTool } from './attach_files/attach_files.js';
import { askForSomethingTool } from './ask_for_something/ask_for_something.js';
import { askQuestionToUserTool } from './ask_question_to_user/ask_question_to_user.js';
import { embedUrlTool } from './embed_url/embed_url.js';
import { readTodosTool } from './read_todos/read_todos.js';
import { todoWriteTool } from './todo_write/todo_write.js';
import { submitPlanTool } from './submit_plan/submit_plan.js';
import { createSubAgentTool } from './create_sub_agent/create_sub_agent.js';
import { callSubAgentTool } from './call_sub_agent/call_sub_agent.js';
import { listSubAgentsTool } from './list_sub_agents/list_sub_agents.js';
import { createSkillTool } from './create_skill/create_skill.js';
import { listSkillsTool } from './list_skills/list_skills.js';
import { manageSlidesTool } from './manage_slides/manage_slides.js';
import { presentSlidesTool } from './present_slides/present_slides.js';
import { organizeSlidesTool } from './organize_slides/organize_slides.js';
import { RESTRICTED_SUB_AGENT_TOOLS } from '../sub-agents/index.js';
import { listAvailableMcpServersTool } from './list_available_mcp_servers/list_available_mcp_servers.js';
import { connectLocalMcpServerTool } from './connect_local_mcp_server/connect_local_mcp_server.js';
import { connectRemoteMcpTool } from './connect_remote_mcp/connect_remote_mcp.js';
import { listAvailableApplicationConnectorsTool } from './list_available_application_connectors/list_available_application_connectors.js';
import { connectApplicationsConnectorsTool } from './connect_applications_connectors/connect_applications_connectors.js';
import { memorySearchTool } from './memory_search/memory_search.js';
import { knowledgeSearchTool } from './knowledge_search/knowledge_search.js';
import { githubRepositorySearchTool } from './github_repository_search/github_repository_search.js';
import { webSearchTool } from './web_search/web_search.js';
import { imageSearchTool } from './image_search/image_search.js';
import { fatchWebUrlsTool } from './fatch_web_urls/fatch_web_urls.js';
import { generateSpeechTool } from './generate_speech/generate_speech.js';
import { createCheckpointTool } from './create_checkpoint/create_checkpoint.js';
import { listCheckpointsTool } from './list_checkpoints/list_checkpoints.js';
import { restoreCheckpointTool } from './restore_checkpoint/restore_checkpoint.js';
import { scheduleCreateTool } from './schedule/schedule_create.js';
import { scheduleListTool } from './schedule/schedule_list.js';
import { scheduleGetTool } from './schedule/schedule_get.js';
import { scheduleRunNowTool } from './schedule/schedule_run_now.js';
import { scheduleDeleteTool } from './schedule/schedule_delete.js';
import {
  executeMcpTool,
  getMcpOpenAIToolDefinitions,
  isMcpToolName,
} from '../mcp/index.js';
import {
  executeConnectorTool,
  getConnectorToolDefinitionsSync,
  isConnectorToolName,
} from '../connector/index.js';
import {
  ALL_MULTI_AGENT_TOOLS,
  MULTI_AGENT_TOOL_NAME_SET,
} from '../multi-agent/tools/registry.js';

export * from './types.js';

export const ALL_TOOLS: MythgramTool<any>[] = [
  fileWriteTool,
  fileReadTool,
  fileListTool,
  readDirectoryTool,
  grepTool,
  astgrepTool,
  globTool,
  lspTool,
  strReplaceTool,
  applyPatchTool,
  readImageTool,
  scanQrCodeTool,
  fetchTextFromImageTool,
  archiveFilesTool,
  extractArchiveTool,
  shallTool,
  waitTool,
  saveArtifactsTool,
  listArtifactsTool,
  showArtifactToUserTool,
  attachFilesTool,
  askForSomethingTool,
  askQuestionToUserTool,
  embedUrlTool,
  readTodosTool,
  todoWriteTool,
  submitPlanTool,
  createSubAgentTool,
  callSubAgentTool,
  listSubAgentsTool,
  createSkillTool,
  listSkillsTool,
  manageSlidesTool,
  presentSlidesTool,
  organizeSlidesTool,
  listAvailableMcpServersTool,
  connectLocalMcpServerTool,
  connectRemoteMcpTool,
  listAvailableApplicationConnectorsTool,
  connectApplicationsConnectorsTool,
  memorySearchTool,
  knowledgeSearchTool,
  githubRepositorySearchTool,
  webSearchTool,
  imageSearchTool,
  fatchWebUrlsTool,
  generateSpeechTool,
  createCheckpointTool,
  listCheckpointsTool,
  restoreCheckpointTool,
  scheduleCreateTool,
  scheduleListTool,
  scheduleGetTool,
  scheduleRunNowTool,
  scheduleDeleteTool,
];

/**
 * Multi-agent team tools, registered in the same native tool registry.
 *
 * Declared as a function (not a top-level const) so importing `ALL_MULTI_AGENT_TOOLS` from the
 * registry stays live even when the module graph is entered through a multi-agent tool first —
 * `tools/index` -> `registry` -> `engine` -> `tools/index` is circular.
 */
export function getMultiAgentTools(): MythgramTool<any>[] {
  return ALL_MULTI_AGENT_TOOLS;
}

/** Backwards-compatible accessor for the multi-agent tool list. */
export { ALL_MULTI_AGENT_TOOLS as MULTI_AGENT_TOOLS };

export function getAllNativeToolNames(): string[] {
  return [...ALL_TOOLS, ...ALL_MULTI_AGENT_TOOLS].map((t) => t.name);
}

export const TOOLS_MAP = new Map<string, MythgramTool<any>>(
  ALL_TOOLS.map((t) => [t.name, t])
);

/**
 * Lazy lookup so touching this map (e.g. through `executeNativeTool`) never forces the
 * multi-agent tool modules to finish initialising during a circular import.
 */
export function getAllNativeToolsMap(): Map<string, MythgramTool<any>> {
  return new Map<string, MythgramTool<any>>(
    [...ALL_TOOLS, ...ALL_MULTI_AGENT_TOOLS].map((t) => [t.name, t])
  );
}

export { MULTI_AGENT_TOOL_NAME_SET };

export const SUB_AGENT_ALLOWED_TOOLS: MythgramTool<any>[] = ALL_TOOLS.filter(
  (t) => !RESTRICTED_SUB_AGENT_TOOLS.has(t.name)
);

/**
 * read_image is intentionally always exposed to the model. When the active model has no
 * vision support the tool itself returns a clear error message that tells the LLM to keep
 * going with OCR/QR tools instead of aborting the task (see read_image.execute).
 *
 * `allowedToolNames` restricts the exposed toolset to the given names. An empty or missing
 * list exposes every tool of the main runtime.
 */
export function getOpenAIToolsList(
  _visionSupport: boolean = true,
  allowedToolNames?: string[]
) {
  const allowed =
    allowedToolNames && allowedToolNames.length > 0 ? new Set(allowedToolNames) : null;
  const nativeSource = allowed
    ? [...ALL_TOOLS, ...ALL_MULTI_AGENT_TOOLS].filter((t) => allowed.has(t.name))
    : ALL_TOOLS;
  const native = nativeSource.map((t) => toOpenAIToolDefinition(t));
  const mcp = getMcpOpenAIToolDefinitions().filter(
    (def) => !allowed || allowed.has(def.function.name)
  );
  const connectors = getConnectorToolDefinitionsSync().filter(
    (def) => !allowed || allowed.has(def.function.name)
  );
  return [...native, ...mcp, ...connectors];
}

/**
 * Returns OpenAI tool definitions filtered for a sub-agent.
 * Strictly excludes all 12 restricted sub-agent tools.
 */
export function getSubAgentOpenAIToolsList(
  allowedToolNames?: string[],
  _visionSupport: boolean = true
) {
  const allowedSet =
    allowedToolNames && allowedToolNames.length > 0
      ? new Set(
          allowedToolNames.filter(
            (n) => !RESTRICTED_SUB_AGENT_TOOLS.has(n) && !MULTI_AGENT_TOOL_NAME_SET.has(n)
          )
        )
      : null;

  const native = SUB_AGENT_ALLOWED_TOOLS.filter((t) =>
    allowedSet ? allowedSet.has(t.name) : true
  ).map((t) => toOpenAIToolDefinition(t));
  return [
    ...native,
    ...getMcpOpenAIToolDefinitions({ subAgent: true }),
    ...getConnectorToolDefinitionsSync({ subAgent: true }),
  ];
}

export async function executeNativeTool(
  toolName: string,
  rawArgs: any,
  context: ToolContext
): Promise<any> {
  if (context.isSubAgent && RESTRICTED_SUB_AGENT_TOOLS.has(toolName)) {
    throw new Error(
      `Tool "${toolName}" is restricted and cannot be executed by a sub-agent.`
    );
  }
  if (MULTI_AGENT_TOOL_NAME_SET.has(toolName) && !context.multiAgent) {
    throw new Error(
      `Tool "${toolName}" is only available inside a multi-agent team.`
    );
  }
  if (isMcpToolName(toolName)) {
    return await executeMcpTool(toolName, rawArgs || {}, {
      subAgent: Boolean(context.isSubAgent),
    });
  }
  if (isConnectorToolName(toolName)) {
    if (context.isSubAgent) {
      const flags = getConnectorToolDefinitionsSync({ subAgent: true });
      if (!flags.some((def) => def.function.name === toolName)) {
        throw new Error(
          `Connector tool "${toolName}" is not shared with sub-agents.`
        );
      }
    }
    return await executeConnectorTool(toolName, rawArgs || {});
  }
  const tool = getAllNativeToolsMap().get(toolName);
  if (!tool) {
    throw new Error(`Unknown native tool: ${toolName}`);
  }
  const parsedArgs = tool.schema.parse(rawArgs);
  return await tool.execute(parsedArgs, context);
}
