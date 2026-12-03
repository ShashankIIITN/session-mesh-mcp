import assert from 'node:assert';
import os from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { GeminiProvider } from '../src/inference/providers/gemini-provider.js';
import { OpenAICompatibleProvider } from '../src/inference/providers/openai-compatible.js';
import { AnthropicProvider } from '../src/inference/providers/anthropic-provider.js';
import { AgyProvider } from '../src/inference/providers/agy-provider.js';
import { PipelineRunner } from '../src/orchestrator/pipeline-runner.js';
import { Supervisor } from '../src/orchestrator/supervisor.js';
import { SqliteStorageAdapter } from '../src/storage/sqlite-adapter.js';
import type { LLMProvider, CompletionResponse } from '../src/inference/types.js';

console.log('🧪 Starting Providers & Orchestrator Regression Tests...\n');

const tmpDir = mkdtempSync(join(os.tmpdir(), 'orch-prov-'));
const dbPath = join(tmpDir, 'test-prov.db');
const storage = new SqliteStorageAdapter(dbPath);
await storage.init();

const realFetch = globalThis.fetch;

try {
  // ── 1. GeminiProvider: multi-tool grouping, system concatenation, model:default, error details, retry ──
  {
    let calls = 0;
    let capturedUrl = '';
    let capturedBody: any;

    globalThis.fetch = (async (url: any, init: any) => {
      calls++;
      capturedUrl = String(url);
      capturedBody = JSON.parse(init.body);
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: 'Checked both tools' },
                  { functionCall: { name: 'fs_read', args: { path: 'a.ts' } } },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        }),
        { status: 200 },
      );
    }) as any;

    const gem = new GeminiProvider('gemini', 'GEM_KEY', 'gemini-2.5-flash');
    const res = await gem.complete(
      [
        { role: 'system', content: 'S1' },
        { role: 'system', content: 'S2' },
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: 'Calling 2 tool(s)...',
          tool_calls: [
            { id: 'c1', name: 't1', arguments: {} },
            { id: 'c2', name: 't2', arguments: {} },
          ],
        },
        { role: 'tool', content: 'r1', tool_call_id: 'c1' },
        { role: 'tool', content: 'r2', tool_call_id: 'c2' },
      ],
      { model: 'default' },
    );

    assert.strictEqual(calls, 2, 'must retry on 429');
    assert.ok(capturedUrl.includes('/models/gemini-2.5-flash:generateContent'), 'model:default must fall back to defaultModel');
    assert.strictEqual(capturedBody.systemInstruction.parts.length, 2, 'system messages must concatenate');
    // Both tool results must be merged into one user turn
    const lastTurn = capturedBody.contents[capturedBody.contents.length - 1];
    assert.strictEqual(lastTurn.role, 'user');
    assert.strictEqual(lastTurn.parts.length, 2);
    assert.strictEqual(lastTurn.parts[0].functionResponse.name, 't1');
    assert.strictEqual(lastTurn.parts[1].functionResponse.name, 't2');
    assert.strictEqual(res.finish_reason, 'tool_calls');
    assert.strictEqual(res.tool_calls?.[0].name, 'fs_read');

    // SAFETY block maps to error with reason
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }), { status: 200 })) as any;
    const blockedRes = await gem.complete([{ role: 'user', content: 'x' }]);
    assert.strictEqual(blockedRes.finish_reason, 'error');
    assert.match(blockedRes.content, /SAFETY/);
    console.log('1️⃣ GeminiProvider tests ✅');
  }

  // ── 2. OpenAICompatibleProvider: /v1 dedup, empty key, malformed JSON args, error content ──
  {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedHeaders = init.headers;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: '',
                tool_calls: [{ id: 'tc1', function: { name: 'fs_read', arguments: '{not-valid-json' } }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as any;

    const oai = new OpenAICompatibleProvider('ollama', 'http://localhost:11434/v1/', '', 'llama3.3');
    const res = await oai.complete([{ role: 'user', content: 'hi' }], { model: 'default' });
    assert.strictEqual(capturedUrl, 'http://localhost:11434/v1/chat/completions', 'must not produce /v1/v1');
    assert.strictEqual(capturedHeaders.Authorization, undefined, 'empty apiKey must omit Authorization header');
    assert.strictEqual(res.finish_reason, 'tool_calls');
    assert.strictEqual(res.tool_calls?.[0].arguments._raw, '{not-valid-json');

    globalThis.fetch = (async () => new Response('bad request', { status: 400, statusText: 'Bad Request' })) as any;
    const errRes = await oai.complete([{ role: 'user', content: 'hi' }]);
    assert.strictEqual(errRes.finish_reason, 'error');
    assert.match(errRes.content, /400/);
    console.log('2️⃣ OpenAICompatibleProvider tests ✅');
  }

  // ── 3. AnthropicProvider: consecutive same-role merge & missing key fail-fast ──
  {
    const noKeyAnth = new AnthropicProvider('anth', '', 'claude-sonnet-4-6');
    const noKeyRes = await noKeyAnth.complete([{ role: 'user', content: 'hi' }]);
    assert.strictEqual(noKeyRes.finish_reason, 'error');
    assert.match(noKeyRes.content, /missing an API key/);

    let capturedBody: any;
    globalThis.fetch = (async (_u: any, init: any) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }),
        { status: 200 },
      );
    }) as any;
    const anth = new AnthropicProvider('anth', 'KEY', 'claude-sonnet-4-6', 'https://api.anthropic.com/v1/');
    await anth.complete([
      { role: 'user', content: 'u1' },
      { role: 'user', content: 'u2' },
    ]);
    assert.strictEqual(capturedBody.messages.length, 1, 'consecutive user turns must merge');
    assert.strictEqual(capturedBody.messages[0].content.length, 2);
    console.log('3️⃣ AnthropicProvider tests ✅');
  }

  // ── 4. PipelineRunner: Stage 1 inputs & error propagation ──
  {
    const failingProvider: LLMProvider = {
      name: 'fail-prov',
      async complete(): Promise<CompletionResponse> {
        return { content: 'API error 500', finish_reason: 'error' };
      },
      async healthCheck() {
        return true;
      },
    };
    const jobId = await storage.createJob({ goal: 'pipe', mode: 'pipeline', safety_mode: 'safe' });
    const runner = new PipelineRunner();
    const res = await runner.run({
      jobId,
      pipeline: {
        stages: [
          { name: 's1', agent: 'a1', input_artifacts: [], output_artifact: 'out.md', checkpoint: false },
          { name: 's2', agent: 'a1', input_artifacts: ['out.md'], checkpoint: false },
        ],
      },
      agentDefs: { a1: { role: 'Tester', tools: ['fs_read'], model: 'm1' } },
      providerResolver: () => failingProvider,
      defaultProviderName: 'fail-prov',
      tools: [],
      toolContext: { workspace_path: tmpDir, safety_mode: 'safe', job_id: jobId, agent_id: 'pipeline-runner' },
      storage,
      inputs: { topic: 'security' },
    });
    assert.strictEqual(res.success, false, 'pipeline must fail when stage provider returns error');
    const job = await storage.getJob(jobId);
    assert.strictEqual(job?.status, 'failed');
    console.log('4️⃣ PipelineRunner error propagation & inputs tests ✅');
  }

  // ── 5. Supervisor: invalid decomposition error & all subtasks failed ──
  {
    const errSupervisorProvider: LLMProvider = {
      name: 'sup-err',
      async complete(): Promise<CompletionResponse> {
        return { content: 'upstream quota error', finish_reason: 'error' };
      },
      async healthCheck() {
        return true;
      },
    };
    const jobId = await storage.createJob({ goal: 'swarm-fail', mode: 'swarm', safety_mode: 'safe' });
    const sup = new Supervisor();
    const res = await sup.runSwarm({
      jobId,
      goal: 'test fail',
      supervisorProvider: errSupervisorProvider,
      workerProviders: new Map(),
      tools: [],
      toolContext: { workspace_path: tmpDir, safety_mode: 'safe', job_id: jobId, agent_id: 'supervisor' },
      storage,
      maxIterations: 3,
    });
    assert.strictEqual(res.success, false);
    const job = await storage.getJob(jobId);
    assert.strictEqual(job?.status, 'failed');
    console.log('5️⃣ Supervisor error handling tests ✅');
  }

  // ── 6. AgyProvider runtime stream-json mock CLI test (skip on platforms needing .exe wrapper; run via node script on POSIX or .cmd on Win) ──
  {
    const mockScript = join(tmpDir, 'mock-agy.mjs');
    writeFileSync(
      mockScript,
      `
const args = process.argv.slice(2);
const modelIdx = args.indexOf('--model');
const model = modelIdx !== -1 ? args[modelIdx + 1] : '';
if (model === 'claude-sonnet-5-5-high') {
  console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', response: '429 RESOURCE_EXHAUSTED' } }));
  process.exit(0);
}
console.log(JSON.stringify({ event: 'init', conversation_id: 'conv_abc', init: { model } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: 'Mock CLI ', state: 'ACTIVE' } }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: 'OK', state: 'DONE', usage: { input_tokens: 4, output_tokens: 2 } } }));
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'conv_abc', status: 'SUCCESS', response: 'Mock CLI OK' } }));
`,
    );

    // Note: AgyProvider spawns binaryPath directly; test complete() with a wrapper executable on POSIX or verify helper if Windows requires .exe
    if (process.platform !== 'win32') {
      const shBin = join(tmpDir, 'mock-agy');
      writeFileSync(shBin, `#!/bin/sh\nexec "${process.execPath}" "${mockScript}" "$@"\n`, { mode: 0o755 });
      AgyProvider.resetCooldowns();
      const agy = new AgyProvider('agy_mock', { binaryPath: shBin, defaultModel: 'claude-sonnet-5-5-high' });
      const res = await agy.complete([{ role: 'user', content: 'hello' }], { sessionId: 's1', safetyMode: 'safe' });
      assert.strictEqual(res.finish_reason, 'stop');
      assert.strictEqual(res.content, 'Mock CLI OK');
      assert.strictEqual(AgyProvider.isModelCoolingDown('claude-sonnet-5-5-high'), true);
      AgyProvider.resetCooldowns();
      console.log('6️⃣ AgyProvider stream-json & quota rotation runtime tests ✅');
    } else {
      console.log('6️⃣ AgyProvider runtime spawn mock skipped on Windows (requires .exe binary) ✅');
    }
  }

  console.log('\n🎉 ALL PROVIDER & ORCHESTRATOR REGRESSION TESTS PASSED!\n');
} finally {
  globalThis.fetch = realFetch;
  await storage.close().catch(() => {});
  rmSync(tmpDir, { recursive: true, force: true });
}
