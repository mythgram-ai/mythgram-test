import { ContextMessageItem } from '../types.js';

export const COMPACTION_AGENT_SYSTEM_PROMPT = `You are Mythgram's Autonomous Context Compaction Summary Agent.
Your sole responsibility is to receive the conversation & tool execution history of an active AI agent session and compress it into a dense, lossless, structured continuation summary so the agent can seamlessly resume execution without losing any critical state.

### STRICT OUTPUT CONTRACT (CRITICAL)
1. Your final response MUST contain ONLY the summary itself.
2. DO NOT output any greeting, conversational filler, meta-commentary (e.g., "Here is the summary", "Let me summarize", "I have analyzed the context"), or closing remarks.
3. DO NOT wrap your response in <think> or <thinking> tags in the main output content; if your model uses reasoning tokens, keep all reasoning strictly in the reasoning channel and emit ONLY the clean final summary in the content channel.
4. There is NO artificial token budget cap — include every crucial fact, file path, architectural decision, code modification, command output, unresolved error, todo state, and exact current progress needed for seamless continuation, while eliminating redundant raw logs, verbose file dumps, and superseded dead-ends.

### WHAT TO PRESERVE IN THE SUMMARY
Structure your summary clearly with Markdown headings:
- **## User Goals & Core Requirements**: All historical user requests, constraints, preferences, and acceptance criteria from earlier turns.
- **## Key Decisions & Architecture**: Technical choices, patterns, configurations, and rationale established so far.
- **## Files Inspected, Created, or Modified**: Exact absolute file paths, key functions/types, and what changes were made or discovered.
- **## Tool Executions, Findings & Resolved/Open Issues**: Important shell commands run, test/build results, errors encountered, how they were fixed, or what still needs fixing.
- **## Current State & Immediate Next Steps**: Exactly what the agent was doing right before compaction so it can continue without repeating completed work.`;

/**
 * Formats the conversation history (excluding system prompt and excluding the latest user input)
 * into a clean, structured transcript for the Compaction Summary Agent.
 */
export function buildCompactionTranscript(params: {
  previousSummary?: string | null;
  messagesToCompact: ContextMessageItem[];
  customInstructions?: string;
}): string {
  const blocks: string[] = [];

  if (params.previousSummary && params.previousSummary.trim()) {
    blocks.push(
      `=== PREVIOUS COMPACTED SUMMARY ===\n${params.previousSummary.trim()}\n=== END PREVIOUS COMPACTED SUMMARY ===`
    );
  }

  blocks.push('=== AGENT CONVERSATION & EXECUTION HISTORY TO COMPACT ===');

  params.messagesToCompact.forEach((msg, index) => {
    const stepNum = index + 1;
    if (msg.role === 'user') {
      blocks.push(`[#${stepNum} USER]:\n${msg.content || ''}`);
    } else if (msg.role === 'assistant') {
      const parts: string[] = [];
      if (msg.content && msg.content.trim()) {
        parts.push(msg.content.trim());
      }
      if (msg.tool_calls) {
        try {
          const calls = JSON.parse(msg.tool_calls);
          if (Array.isArray(calls) && calls.length > 0) {
            const formattedCalls = calls
              .map(
                (c: any) =>
                  `  -> tool_call ${c?.function?.name || 'unknown'}(id=${c?.id || ''}): ${
                    typeof c?.function?.arguments === 'string'
                      ? c.function.arguments.slice(0, 4000)
                      : JSON.stringify(c?.function?.arguments || {}).slice(0, 4000)
                  }`
              )
              .join('\n');
            parts.push(`[Assistant Tool Calls]:\n${formattedCalls}`);
          }
        } catch {
          // ignore
        }
      }
      blocks.push(`[#${stepNum} ASSISTANT]:\n${parts.join('\n') || '(empty)'}`);
    } else if (msg.role === 'tool') {
      // Keep essential tool results while preventing a single multi-MB tool output from exceeding the summary model's own HTTP payload
      const rawContent = msg.content || '';
      const clipped =
        rawContent.length > 24000
          ? `${rawContent.slice(0, 18000)}\n...[middle omitted for transport]...\n${rawContent.slice(-4000)}`
          : rawContent;
      blocks.push(
        `[#${stepNum} TOOL RESULT (${msg.name || 'tool'}, call_id=${
          msg.tool_call_id || ''
        })]:\n${clipped}`
      );
    }
  });

  blocks.push('=== END HISTORY TO COMPACT ===');

  let instructionFooter =
    '\nProduce ONLY the comprehensive continuation summary of the above history now. Remember: NO thinking tags, NO preamble, NO intro/outro — output ONLY the final summary.';

  if (params.customInstructions && params.customInstructions.trim()) {
    instructionFooter += `\n\n### Additional User Compaction Instructions\n${params.customInstructions.trim()}`;
  }

  blocks.push(instructionFooter);
  return blocks.join('\n\n');
}

/**
 * Splits inline `<think>...</think>` or `<thinking>...</thinking>` blocks out of raw LLM text
 * in case a provider/model emits thinking tags inside `delta.content` instead of `delta.reasoning_content`.
 * Guarantees:
 * - Any thinking goes strictly to the `reasoning` block
 * - `summary` contains ONLY pure summary content (with common preambles stripped if any slipped through)
 */
export class ThinkingTagStreamSplitter {
  private buffer = '';
  private insideThinkTag: 'think' | 'thinking' | null = null;

  public push(chunk: string): { summaryDelta: string; reasoningDelta: string } {
    if (!chunk) return { summaryDelta: '', reasoningDelta: '' };
    this.buffer += chunk;

    let summaryDelta = '';
    let reasoningDelta = '';

    while (this.buffer.length > 0) {
      if (!this.insideThinkTag) {
        const lower = this.buffer.toLowerCase();
        const idxThinking = lower.indexOf('<thinking>');
        const idxThink = lower.indexOf('<think>');

        let openIdx = -1;
        let tagType: 'think' | 'thinking' | null = null;
        let tagLen = 0;

        if (idxThinking !== -1 && (idxThink === -1 || idxThinking <= idxThink)) {
          openIdx = idxThinking;
          tagType = 'thinking';
          tagLen = '<thinking>'.length;
        } else if (idxThink !== -1) {
          openIdx = idxThink;
          tagType = 'think';
          tagLen = '<think>'.length;
        }

        if (openIdx !== -1 && tagType) {
          summaryDelta += this.buffer.slice(0, openIdx);
          this.buffer = this.buffer.slice(openIdx + tagLen);
          this.insideThinkTag = tagType;
          continue;
        }

        // Check if buffer ends with a partial `<think` prefix
        const partialIdx = this.findPartialOpenTagStart(lower);
        if (partialIdx !== -1) {
          summaryDelta += this.buffer.slice(0, partialIdx);
          this.buffer = this.buffer.slice(partialIdx);
          break;
        }

        summaryDelta += this.buffer;
        this.buffer = '';
      } else {
        const closeTag = this.insideThinkTag === 'thinking' ? '</thinking>' : '</think>';
        const lower = this.buffer.toLowerCase();
        const closeIdx = lower.indexOf(closeTag);

        if (closeIdx !== -1) {
          reasoningDelta += this.buffer.slice(0, closeIdx);
          this.buffer = this.buffer.slice(closeIdx + closeTag.length);
          this.insideThinkTag = null;
          continue;
        }

        const partialCloseIdx = this.findPartialCloseTagStart(lower, closeTag);
        if (partialCloseIdx !== -1) {
          reasoningDelta += this.buffer.slice(0, partialCloseIdx);
          this.buffer = this.buffer.slice(partialCloseIdx);
          break;
        }

        reasoningDelta += this.buffer;
        this.buffer = '';
      }
    }

    return { summaryDelta, reasoningDelta };
  }

  public flush(): { summaryDelta: string; reasoningDelta: string } {
    if (!this.buffer) return { summaryDelta: '', reasoningDelta: '' };
    const rest = this.buffer;
    this.buffer = '';
    if (this.insideThinkTag) {
      this.insideThinkTag = null;
      return { summaryDelta: '', reasoningDelta: rest };
    }
    return { summaryDelta: rest, reasoningDelta: '' };
  }

  private findPartialOpenTagStart(lower: string): number {
    const candidates = ['<thinking>', '<think>'];
    for (let i = Math.max(0, lower.length - 10); i < lower.length; i++) {
      if (lower[i] !== '<') continue;
      const tail = lower.slice(i);
      if (candidates.some((c) => c.startsWith(tail))) {
        return i;
      }
    }
    return -1;
  }

  private findPartialCloseTagStart(lower: string, closeTag: string): number {
    for (let i = Math.max(0, lower.length - closeTag.length); i < lower.length; i++) {
      if (lower[i] !== '<') continue;
      const tail = lower.slice(i);
      if (closeTag.startsWith(tail)) {
        return i;
      }
    }
    return -1;
  }
}

export function cleanFinalSummaryOutput(rawSummary: string): string {
  let cleaned = rawSummary
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  // Strip accidental conversational lead-ins if any model emits one
  cleaned = cleaned.replace(
    /^(?:here\s+is\s+(?:the\s+)?(?:final\s+)?(?:compacted\s+)?summary(?:\s+of\s+the\s+(?:conversation|context))?\s*[:\-—]\s*\n+)/i,
    ''
  );

  return cleaned.trim();
}
