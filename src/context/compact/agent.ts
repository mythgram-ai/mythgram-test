import { getProviderRuntimeCredentials } from '../../providers/index.js';
import { db } from '../../db/index.js';
import {
  COMPACTION_AGENT_SYSTEM_PROMPT,
  ThinkingTagStreamSplitter,
  buildCompactionTranscript,
  cleanFinalSummaryOutput,
} from './prompt.js';
import { ContextMessageItem } from '../types.js';

export interface CompactionAgentRunParams {
  runId: string;
  sessionId: string;
  targetId: string;
  providerId: string;
  modelId: string;
  reasoningEffort?: string;
  previousSummary?: string | null;
  messagesToCompact: ContextMessageItem[];
  customInstructions?: string;
  signal?: AbortSignal;
  onReasoningDelta?: (delta: string, fullReasoning: string) => void;
  onSummaryDelta?: (delta: string, fullSummary: string) => void;
}

export interface CompactionAgentResult {
  /** ONLY the final clean summary — zero thinking, zero preamble, no token budget restriction */
  summary: string;
  /** Separate reasoning / thinking stream captured in its own block */
  reasoning: string;
  totalTokens?: number;
}

/**
 * Context Compaction Summary Agent (`src/context/compact/agent.ts`):
 * - Uses the exact same LLM provider, base URL, API key, headers, model, and reasoning settings
 *   as the user's main agent.
 * - Has NO token budget restriction (`max_tokens` is NEVER set so the agent generates as complete
 *   a summary as needed).
 * - Separates all reasoning / thinking into `reasoning` (emitted via `onReasoningDelta` for the
 *   Reasoning/Thinking UI block) while `summary` (emitted via `onSummaryDelta` and returned as final output)
 *   contains strictly ONLY the pure final summary.
 */
export async function runCompactionSummaryAgent(
  params: CompactionAgentRunParams
): Promise<CompactionAgentResult> {
  const creds = getProviderRuntimeCredentials(params.providerId, params.modelId);
  const mainReasoningEffort = db.getSetting('reasoning_effort', 'default');
  let effectiveEffort =
    params.reasoningEffort && params.reasoningEffort !== 'inherit'
      ? params.reasoningEffort
      : mainReasoningEffort;

  const transcript = buildCompactionTranscript({
    previousSummary: params.previousSummary,
    messagesToCompact: params.messagesToCompact,
    customInstructions: params.customInstructions,
  });

  const apiMessages = [
    {
      role: 'system',
      content: COMPACTION_AGENT_SYSTEM_PROMPT,
    },
    {
      role: 'user',
      content: transcript,
    },
  ];

  let fullSummary = '';
  let fullReasoning = '';
  let totalTokens = 0;

  const splitter = new ThinkingTagStreamSplitter();

  const emitReasoning = (delta: string) => {
    if (!delta) return;
    fullReasoning += delta;
    params.onReasoningDelta?.(delta, fullReasoning);
  };

  const emitSummary = (delta: string) => {
    if (!delta) return;
    fullSummary += delta;
    params.onSummaryDelta?.(delta, fullSummary);
  };

  while (!params.signal?.aborted) {
    try {
      const endpoint = `${creds.baseUrl.replace(/\/+$/, '')}/chat/completions`;
      const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...creds.headers,
      };
      if (creds.apiKey && creds.apiKey.trim()) {
        reqHeaders['Authorization'] = `Bearer ${creds.apiKey.trim()}`;
      }

      // IMPORTANT: No `max_tokens` or `max_completion_tokens` cap — unlimited summary budget
      const body: Record<string, any> = {
        model: params.modelId || 'gpt-4o',
        messages: apiMessages,
        stream: true,
      };

      if (effectiveEffort && effectiveEffort !== 'default') {
        body.reasoning_effort = effectiveEffort;
      }

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(body),
        signal: params.signal,
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        if (response.status >= 502 && response.status <= 504) {
          throw new TypeError(`Transient gateway status ${response.status}`);
        }
        if (
          response.status === 400 &&
          body.reasoning_effort &&
          errBody.toLowerCase().includes('reasoning')
        ) {
          effectiveEffort = 'default';
          continue;
        }
        throw new Error(
          `Compaction Summary Agent API Error (${response.status}): ${
            errBody || response.statusText
          }`
        );
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream') && !response.body) {
        const json: any = await response.json();
        const choice = json.choices?.[0]?.message;
        const rawReasoning =
          choice?.reasoning_content || choice?.reasoning || choice?.thinking || '';
        if (rawReasoning) {
          emitReasoning(rawReasoning);
        }
        if (choice?.content) {
          const split = splitter.push(choice.content);
          if (split.reasoningDelta) emitReasoning(split.reasoningDelta);
          if (split.summaryDelta) emitSummary(split.summaryDelta);
          const tail = splitter.flush();
          if (tail.reasoningDelta) emitReasoning(tail.reasoningDelta);
          if (tail.summaryDelta) emitSummary(tail.summaryDelta);
        }
        return {
          summary: cleanFinalSummaryOutput(fullSummary),
          reasoning: fullReasoning.trim(),
          totalTokens: json.usage?.total_tokens,
        };
      }

      const reader = response.body!.getReader();
      const decoder = new TextDecoder('utf-8');
      let sseBuffer = '';

      while (!params.signal?.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });

        const lines = sseBuffer.split(/\r?\n/);
        sseBuffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (dataStr === '[DONE]') continue;

          try {
            const parsed = JSON.parse(dataStr);
            if (parsed.usage?.total_tokens) {
              totalTokens = parsed.usage.total_tokens;
            }
            const delta = parsed.choices?.[0]?.delta;
            if (!delta) continue;

            const reasoningDelta =
              delta.reasoning_content || delta.reasoning || delta.thinking || '';
            if (reasoningDelta) {
              emitReasoning(reasoningDelta);
            }

            if (delta.content) {
              const split = splitter.push(delta.content);
              if (split.reasoningDelta) emitReasoning(split.reasoningDelta);
              if (split.summaryDelta) emitSummary(split.summaryDelta);
            }
          } catch {
            // ignore partial JSON line
          }
        }
      }

      const tail = splitter.flush();
      if (tail.reasoningDelta) emitReasoning(tail.reasoningDelta);
      if (tail.summaryDelta) emitSummary(tail.summaryDelta);

      return {
        summary: cleanFinalSummaryOutput(fullSummary),
        reasoning: fullReasoning.trim(),
        totalTokens,
      };
    } catch (err: any) {
      if (params.signal?.aborted) {
        throw err;
      }
      const isNetworkIssue =
        err instanceof TypeError ||
        /fetch failed|network|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket|Transient/i.test(
          err?.message || ''
        );
      if (isNetworkIssue) {
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      throw err;
    }
  }

  return {
    summary: cleanFinalSummaryOutput(fullSummary),
    reasoning: fullReasoning.trim(),
    totalTokens,
  };
}
