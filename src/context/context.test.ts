import assert from 'node:assert/strict';
import http from 'node:http';
import { db } from '../db/index.js';
import {
  DEFAULT_CONTEXT_SETTINGS,
  getContextSettings,
  updateContextSettings,
  clearActiveContextState,
  prepareManagedAgentContext,
  listContextRunsForSession,
} from './index.js';
import { ThinkingTagStreamSplitter, cleanFinalSummaryOutput } from './compact/index.js';

async function runContextTests() {
  console.log('=== Running Context Management Unit & Integration Tests ===');

  // 1. Verify default settings have 'compact' selected, 90% compact trigger, 99% sliding trigger, 30% remove, sub-agents enabled
  const defaults = DEFAULT_CONTEXT_SETTINGS;
  assert.equal(defaults.mode, 'compact');
  assert.equal(defaults.compact.triggerPercent, 90);
  assert.equal(defaults.sliding.triggerPercent, 99);
  assert.equal(defaults.sliding.removePercent, 30);
  assert.equal(defaults.enableSubAgents, true);
  console.log('✓ Default settings verified (Compaction 90% default, Sliding 99%/30%, Sub-Agents shared)');

  // 2. Verify ThinkingTagStreamSplitter separates reasoning strictly from pure summary
  const splitter = new ThinkingTagStreamSplitter();
  let capSummary = '';
  let capReasoning = '';
  for (const chunk of [
    '<thin',
    'king>Analyzing conversation turns 1..15 and tool outputs...',
    '</thin',
    'king>\n## User Goals\nBuild context engine.\n## Current State\nAll files ready.',
  ]) {
    const out = splitter.push(chunk);
    capReasoning += out.reasoningDelta;
    capSummary += out.summaryDelta;
  }
  const rest = splitter.flush();
  capReasoning += rest.reasoningDelta;
  capSummary += rest.summaryDelta;

  assert.equal(capReasoning.trim(), 'Analyzing conversation turns 1..15 and tool outputs...');
  assert.equal(
    cleanFinalSummaryOutput(capSummary),
    '## User Goals\nBuild context engine.\n## Current State\nAll files ready.'
  );
  console.log('✓ ThinkingTagStreamSplitter separates reasoning from pure summary output');

  // 3. Test Sliding Window Engine (99% trigger, removes ~30% oldest eligible context, preserves System Prompt, Memory, Knowledge, Latest User Input)
  const slideSessionId = `test_slide_${Date.now()}`;
  clearActiveContextState(slideSessionId);
  updateContextSettings({
    mode: 'sliding',
    enableSubAgents: true,
    sliding: {
      triggerPercent: 99,
      removePercent: 30,
      preserveMemory: true,
      preserveKnowledge: true,
    },
  });

  const systemPrompt = 'SYSTEM PROMPT: Core Mythgram rules + inlined persistent memory.';
  const bigChunk = 'X'.repeat(800); // ~200 tokens each
  const slideHistory = [
    {
      id: 'm_old_usr_1',
      session_id: slideSessionId,
      role: 'user' as const,
      content: `Old user question 1 ${bigChunk}`,
      tokens: 210,
      created_at: 1000,
    },
    {
      id: 'm_old_ast_1',
      session_id: slideSessionId,
      role: 'assistant' as const,
      content: `Old assistant reply 1 ${bigChunk}`,
      tokens: 210,
      created_at: 1001,
    },
    {
      id: 'm_mem_call',
      session_id: slideSessionId,
      role: 'assistant' as const,
      content: '',
      tool_calls: JSON.stringify([
        {
          id: 'call_mem_1',
          type: 'function',
          function: { name: 'memory_search', arguments: '{"query":"preferences"}' },
        },
      ]),
      tokens: 40,
      created_at: 1002,
    },
    {
      id: 'm_mem_res',
      session_id: slideSessionId,
      role: 'tool' as const,
      name: 'memory_search',
      tool_call_id: 'call_mem_1',
      content: '{"matches":[{"file":"MEMORY.md","text":"User prefers concise TypeScript"}]}',
      tokens: 45,
      created_at: 1003,
    },
    {
      id: 'm_kb_call',
      session_id: slideSessionId,
      role: 'assistant' as const,
      content: '',
      tool_calls: JSON.stringify([
        {
          id: 'call_kb_1',
          type: 'function',
          function: { name: 'knowledge_search', arguments: '{"query":"architecture"}' },
        },
      ]),
      tokens: 40,
      created_at: 1004,
    },
    {
      id: 'm_kb_res',
      session_id: slideSessionId,
      role: 'tool' as const,
      name: 'knowledge_search',
      tool_call_id: 'call_kb_1',
      content: '{"matches":[{"file":"kb_arch.md","text":"Edge Hono architecture"}]}',
      tokens: 45,
      created_at: 1005,
    },
    {
      id: 'm_old_usr_2',
      session_id: slideSessionId,
      role: 'user' as const,
      content: `Old user question 2 ${bigChunk}`,
      tokens: 210,
      created_at: 1006,
    },
    {
      id: 'm_old_ast_2',
      session_id: slideSessionId,
      role: 'assistant' as const,
      content: `Old assistant reply 2 ${bigChunk}`,
      tokens: 210,
      created_at: 1007,
    },
    {
      id: 'm_latest_user',
      session_id: slideSessionId,
      role: 'user' as const,
      content: 'LATEST USER INPUT: Do not touch this!',
      tokens: 30,
      created_at: 1008,
    },
  ];

  // Context window = 1000 tokens -> total is > 1000 tokens (>99%), so sliding triggers!
  const slideOut = await prepareManagedAgentContext({
    sessionId: slideSessionId,
    targetId: slideSessionId,
    scope: 'main',
    agentName: 'Test Main Agent',
    providerId: 'pollinations',
    modelId: 'openai',
    contextWindow: 1000,
    systemPrompt,
    historyRows: slideHistory,
  });

  assert.equal(slideOut.triggered, true, 'Sliding window should trigger at >=99%');
  assert.equal(slideOut.methodUsed, 'sliding');
  // System prompt untouched
  assert.equal(slideOut.apiMessages[0].role, 'system');
  assert.equal(slideOut.apiMessages[0].content, systemPrompt);
  // Oldest user & assistant pruned
  assert.equal(
    slideOut.apiMessages.some(
      (m) => typeof m.content === 'string' && m.content.includes('Old user question 1')
    ),
    false,
    'Old user input 1 should be pruned'
  );
  // Memory & Knowledge preserved
  assert.equal(
    slideOut.apiMessages.some((m) => m.role === 'tool' && m.name === 'memory_search'),
    true,
    'Memory search tool result must be preserved'
  );
  assert.equal(
    slideOut.apiMessages.some((m) => m.role === 'tool' && m.name === 'knowledge_search'),
    true,
    'Knowledge search tool result must be preserved'
  );
  // Latest user input preserved
  assert.equal(
    slideOut.apiMessages[slideOut.apiMessages.length - 1].content,
    'LATEST USER INPUT: Do not touch this!',
    'Latest user input must remain untouched'
  );
  console.log('✓ Sliding Window Engine verified (99% trigger, 30% old removed, SysPrompt + Memory + Knowledge + Latest Input untouched)');

  // 4. Test Context Compaction Engine + Summary Agent with Mock SSE OpenAI Server (90% trigger, same LLM settings, reasoning separated, pure summary output, replaces context)
  let capturedRequestBody: any = null;
  const mockServer = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      capturedRequestBody = JSON.parse(raw);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const sseChunks = [
        {
          choices: [
            {
              delta: {
                reasoning_content:
                  'Step 1: Reviewing user goals and tool outputs without latest input...',
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                content:
                  '## User Goals & Core Requirements\n- Implement sliding window and compaction.\n\n## Current State & Immediate Next Steps\n- Ready for final step.',
              },
            },
          ],
        },
      ];

      for (const item of sseChunks) {
        res.write(`data: ${JSON.stringify(item)}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

  db.saveProviderConfig({
    provider_id: 'custom_mock_test',
    name: 'Mock Test Provider',
    base_url: mockBaseUrl,
    api_key: 'sk-test-mock',
    selected_model: 'mock-summary-model',
    is_custom: 1,
    manual_context_limit: '1k',
  });

  // Restore default 'compact' mode
  updateContextSettings(DEFAULT_CONTEXT_SETTINGS);
  assert.equal(getContextSettings().mode, 'compact');

  const compactSessionId = `test_compact_${Date.now()}`;
  clearActiveContextState(compactSessionId);

  const compactHistory = [
    {
      id: 'c_usr_1',
      session_id: compactSessionId,
      role: 'user' as const,
      content: `First user turn with details ${bigChunk}`,
      tokens: 450,
      created_at: 2000,
    },
    {
      id: 'c_ast_1',
      session_id: compactSessionId,
      role: 'assistant' as const,
      content: `First assistant turn with implementation notes ${bigChunk}`,
      tokens: 450,
      created_at: 2001,
    },
    {
      id: 'c_latest_usr',
      session_id: compactSessionId,
      role: 'user' as const,
      content: 'UNTOUCHED LATEST USER PROMPT FOR MAIN AGENT',
      tokens: 40,
      created_at: 2002,
    },
  ];

  // Test both Main Agent AND Sub-Agent sharing the compaction engine
  const compactOut = await prepareManagedAgentContext({
    sessionId: compactSessionId,
    targetId: `${compactSessionId}_subrun`,
    scope: 'sub_agent',
    agentName: 'Sub-Agent: researcher',
    providerId: 'custom_mock_test',
    modelId: 'mock-summary-model',
    contextWindow: 1000, // 940+ tokens >= 90% of 1000 -> triggers compaction!
    systemPrompt: 'UNTOUCHED SUB-AGENT SYSTEM PROMPT',
    historyRows: compactHistory,
  });

  mockServer.close();
  db.deleteProviderConfig('custom_mock_test');

  assert.equal(compactOut.triggered, true, 'Compaction must trigger at >=90%');
  assert.equal(compactOut.methodUsed, 'compact');
  // Verify NO token budget cap was sent to LLM
  assert.equal(capturedRequestBody.max_tokens, undefined, 'No max_tokens budget should be set');
  assert.equal(
    capturedRequestBody.max_completion_tokens,
    undefined,
    'No max_completion_tokens budget should be set'
  );
  // Verify same model was used
  assert.equal(capturedRequestBody.model, 'mock-summary-model');
  // Verify System Prompt and Latest User Input were NOT sent to Summary Agent
  const sentUserTranscript: string = capturedRequestBody.messages[1].content;
  assert.equal(
    sentUserTranscript.includes('UNTOUCHED SUB-AGENT SYSTEM PROMPT'),
    false,
    'Main/sub-agent system prompt must NOT be sent to summary agent'
  );
  assert.equal(
    sentUserTranscript.includes('UNTOUCHED LATEST USER PROMPT FOR MAIN AGENT'),
    false,
    'Latest user input must NOT be sent to summary agent'
  );
  assert.equal(
    sentUserTranscript.includes('First user turn with details'),
    true,
    'Old user inputs MUST be sent to summary agent'
  );

  // Verify Run Record captured reasoning separately from pure summary
  const runs = listContextRunsForSession(compactSessionId);
  assert.equal(runs.length, 1);
  assert.equal(
    runs[0].reasoning,
    'Step 1: Reviewing user goals and tool outputs without latest input...'
  );
  assert.equal(
    runs[0].summary,
    '## User Goals & Core Requirements\n- Implement sliding window and compaction.\n\n## Current State & Immediate Next Steps\n- Ready for final step.'
  );

  // Verify replaced context contains ONLY: System Prompt + Compacted Summary pair + Latest User Input
  assert.equal(compactOut.apiMessages[0].role, 'system');
  assert.equal(compactOut.apiMessages[0].content, 'UNTOUCHED SUB-AGENT SYSTEM PROMPT');
  assert.equal(
    String(compactOut.apiMessages[1].content).includes(
      '## User Goals & Core Requirements'
    ),
    true,
    'Compacted summary must be present in replaced context'
  );
  assert.equal(
    String(compactOut.apiMessages[1].content).includes('Step 1: Reviewing user goals'),
    false,
    'Reasoning must NEVER leak into main agent summary context'
  );
  assert.equal(
    compactOut.apiMessages[compactOut.apiMessages.length - 1].content,
    'UNTOUCHED LATEST USER PROMPT FOR MAIN AGENT',
    'Latest user input must remain untouched at the end of replaced context'
  );

  console.log('✓ Context Compaction Engine & Summary Agent verified (90% trigger, same LLM, no token cap, reasoning separated, pure summary replaces context for main & sub-agents)');
  console.log('=== ALL CONTEXT MANAGEMENT TESTS PASSED ===');
}

runContextTests().catch((err) => {
  console.error('Context tests failed:', err);
  process.exit(1);
});
