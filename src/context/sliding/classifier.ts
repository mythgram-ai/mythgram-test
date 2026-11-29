import path from 'node:path';
import { getDataDir } from '../../datadir/index.js';
import { ContextMessageItem } from '../types.js';

export interface ProtectedClassification {
  isSystemPrompt: boolean;
  isLatestUserInput: boolean;
  isMemoryRelated: boolean;
  isKnowledgeRelated: boolean;
  isProtected: boolean;
  reason?: string;
}

const MEMORY_TOOL_NAMES = new Set(['memory_search']);
const KNOWLEDGE_TOOL_NAMES = new Set(['knowledge_search']);
const FILE_INSPECT_TOOLS = new Set([
  'file_read',
  'file_write',
  'str_replace',
  'apply_patch',
  'file_list',
  'read_directory',
  'grep',
  'glob',
]);

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, '/').toLowerCase();
}

function referencesDir(text: string, dirPath: string, fallbackMarker: string): boolean {
  if (!text) return false;
  const hay = normalizeSlashes(text);
  const normDir = normalizeSlashes(path.resolve(dirPath));
  if (normDir && hay.includes(normDir)) return true;
  if (hay.includes(fallbackMarker)) return true;
  return false;
}

/**
 * Groups raw history messages into atomic conversational units so we NEVER split
 * an assistant `tool_calls` message from its corresponding `role: 'tool'` results
 * (splitting them would cause OpenAI-compatible APIs to reject with 400 Invalid tool_call_id).
 */
export interface MessageUnit {
  unitIndex: number;
  messages: ContextMessageItem[];
  tokens: number;
  containsLatestUserInput: boolean;
  isMemoryRelated: boolean;
  isKnowledgeRelated: boolean;
  isProtected: boolean;
  protectionReasons: string[];
}

export function groupMessagesIntoAtomicUnits(
  history: ContextMessageItem[],
  opts: {
    preserveMemory: boolean;
    preserveKnowledge: boolean;
  }
): {
  units: MessageUnit[];
  latestUserMessageId: string | null;
} {
  const paths = getDataDir();
  const memoryDir = paths.memoryDir;
  const knowledgeDir = paths.knowledgeDir;

  // Locate the LATEST user input message (old user inputs are allowed to be pruned,
  // ONLY the latest user input and any active ReAct turns after it if part of current step?
  // Requirement: "it's does not include the system prompt, memory, knowledge and latest input
  // (old user inputs are allowed, but the latest user input is not) so make sure this are untouched when deleting the old context.")
  let latestUserIdx = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user') {
      latestUserIdx = i;
      break;
    }
  }
  const latestUserMessageId = latestUserIdx >= 0 ? history[latestUserIdx].id : null;

  // Build atomic units:
  // - A `user` message is its own unit.
  // - An `assistant` message WITH `tool_calls` + all immediately following `tool` messages (or matching `tool_call_id`s) form one atomic unit.
  // - An `assistant` message without `tool_calls` is its own unit.
  // - Any orphan `tool` message is its own unit.
  const units: MessageUnit[] = [];
  const consumedIndices = new Set<number>();

  // Map tool_call_id -> index of tool message(s)
  const toolMsgIndicesByCallId = new Map<string, number[]>();
  history.forEach((msg, idx) => {
    if (msg.role === 'tool' && msg.tool_call_id) {
      const list = toolMsgIndicesByCallId.get(msg.tool_call_id) || [];
      list.push(idx);
      toolMsgIndicesByCallId.set(msg.tool_call_id, list);
    }
  });

  for (let i = 0; i < history.length; i++) {
    if (consumedIndices.has(i)) continue;
    const msg = history[i];
    if (msg.role === 'system') {
      consumedIndices.add(i);
      continue;
    }

    const unitMessages: ContextMessageItem[] = [msg];
    consumedIndices.add(i);

    if (msg.role === 'assistant' && msg.tool_calls) {
      let parsedCalls: any[] = [];
      try {
        parsedCalls = JSON.parse(msg.tool_calls);
      } catch {
        parsedCalls = [];
      }
      if (Array.isArray(parsedCalls) && parsedCalls.length > 0) {
        for (const tc of parsedCalls) {
          const tcId = tc?.id;
          if (tcId && toolMsgIndicesByCallId.has(tcId)) {
            for (const tIdx of toolMsgIndicesByCallId.get(tcId)!) {
              if (!consumedIndices.has(tIdx)) {
                unitMessages.push(history[tIdx]);
                consumedIndices.add(tIdx);
              }
            }
          }
        }
        // Also absorb any immediately adjacent tool messages without matched IDs
        let nextIdx = i + 1;
        while (nextIdx < history.length && history[nextIdx].role === 'tool') {
          if (!consumedIndices.has(nextIdx)) {
            unitMessages.push(history[nextIdx]);
            consumedIndices.add(nextIdx);
          }
          nextIdx++;
        }
      }
    }

    // Determine protection flags for this atomic unit
    let containsLatestUserInput = false;
    let isMemoryRelated = false;
    let isKnowledgeRelated = false;
    const reasons: string[] = [];

    for (const m of unitMessages) {
      if (latestUserMessageId && m.id === latestUserMessageId) {
        containsLatestUserInput = true;
      }

      // Check tool names & arguments & content for Memory / Knowledge
      const toolName = (m.name || '').trim();
      if (MEMORY_TOOL_NAMES.has(toolName)) {
        isMemoryRelated = true;
      }
      if (KNOWLEDGE_TOOL_NAMES.has(toolName)) {
        isKnowledgeRelated = true;
      }

      if (m.tool_calls) {
        try {
          const calls = JSON.parse(m.tool_calls);
          if (Array.isArray(calls)) {
            for (const c of calls) {
              const fnName = c?.function?.name || '';
              const fnArgs = c?.function?.arguments || '';
              if (MEMORY_TOOL_NAMES.has(fnName)) {
                isMemoryRelated = true;
              }
              if (KNOWLEDGE_TOOL_NAMES.has(fnName)) {
                isKnowledgeRelated = true;
              }
              if (FILE_INSPECT_TOOLS.has(fnName)) {
                if (referencesDir(fnArgs, memoryDir, '.mythgram/memory')) {
                  isMemoryRelated = true;
                }
                if (referencesDir(fnArgs, knowledgeDir, '.mythgram/knowledge')) {
                  isKnowledgeRelated = true;
                }
              }
            }
          }
        } catch {
          // ignore
        }
      }

      if (m.role === 'tool') {
        if (FILE_INSPECT_TOOLS.has(toolName)) {
          if (referencesDir(m.content, memoryDir, '.mythgram/memory')) {
            isMemoryRelated = true;
          }
          if (referencesDir(m.content, knowledgeDir, '.mythgram/knowledge')) {
            isKnowledgeRelated = true;
          }
        }
      }

      if (
        m.content &&
        (m.content.includes('## Persistent Memory (.mythgram/memory)') ||
          m.content.includes('[Persistent Memory Context]'))
      ) {
        isMemoryRelated = true;
      }
      if (
        m.content &&
        (m.content.includes('## Persistent Knowledge (.mythgram/knowledge)') ||
          m.content.includes('[Knowledge Base Context]'))
      ) {
        isKnowledgeRelated = true;
      }
    }

    if (containsLatestUserInput) reasons.push('latest_user_input');
    if (opts.preserveMemory && isMemoryRelated) reasons.push('memory');
    if (opts.preserveKnowledge && isKnowledgeRelated) reasons.push('knowledge');

    const unitTokens = unitMessages.reduce((acc, m) => acc + Math.max(1, m.tokens || 0), 0);

    units.push({
      unitIndex: units.length,
      messages: unitMessages,
      tokens: unitTokens,
      containsLatestUserInput,
      isMemoryRelated,
      isKnowledgeRelated,
      isProtected: reasons.length > 0,
      protectionReasons: reasons,
    });
  }

  return { units, latestUserMessageId };
}
