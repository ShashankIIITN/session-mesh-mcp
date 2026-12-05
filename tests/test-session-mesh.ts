import assert from 'node:assert';
import os from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { SqliteStorageAdapter } from '../src/storage/sqlite-adapter.js';
import { BuiltinToolRegistry } from '../src/builtin-tools/tool-registry.js';
import { ProviderRegistry } from '../src/inference/provider-registry.js';
import { AgyProvider } from '../src/inference/providers/agy-provider.js';
import { SessionManager } from '../src/sessions/session-manager.js';
import { loadConfig } from '../src/config/loader.js';
import type { LLMProvider, ChatMessage, CompletionResponse } from '../src/inference/types.js';

class MockSessionLLMProvider implements LLMProvider {
  readonly name = 'mock-llm';
  async complete(messages: ChatMessage[]): Promise<CompletionResponse> {
    const lastMsg = messages[messages.length - 1];
    return {
      content: `Specialist received: "${lastMsg.content}". Analysis complete.`,
      finish_reason: 'stop',
    };
  }
  async healthCheck(): Promise<boolean> {
    return true;
  }
}

async function runSessionMeshTests() {
  console.log('🌐 Starting Cross-Session Agent Mesh Integration Tests...\n');

  const tmpDir = mkdtempSync(join(os.tmpdir(), 'orch-mesh-'));
  const testDbPath = join(tmpDir, 'test-session-mesh.db');

  const config = loadConfig();
  const storage = new SqliteStorageAdapter(testDbPath);
  await storage.init();

  try {
    const providerRegistry = new ProviderRegistry();
    const mockProvider = new MockSessionLLMProvider();
    providerRegistry.register('mock', mockProvider);
    providerRegistry.register('agy', mockProvider);

    const toolRegistry = new BuiltinToolRegistry();
    const sessionManager = new SessionManager(storage, providerRegistry, toolRegistry, config);

    // ── Test 1: invoke_session (Synchronous delegation) ─────────────
    console.log('1️⃣ Testing invokeSession with synchronous execution (await_response: true)...');
    const syncSession = await sessionManager.invokeSession({
      name: 'SecurityAuditor',
      role: 'Security Vulnerability Specialist',
      system_prompt: 'You audit dependencies and source code for security flaws.',
      provider: 'mock',
      model: 'claude-sonnet-4-6',
      initial_message: 'Audit package.json for known vulnerabilities',
      await_response: true,
      parent_session_id: 'coordinator-session-1',
    });

    assert.ok(syncSession.session_id, 'Session ID must be created');
    assert.strictEqual(syncSession.name, 'SecurityAuditor');
    assert.strictEqual(syncSession.status, 'completed');
    assert.ok(syncSession.response?.includes('Analysis complete'), 'Should contain LLM response');
    console.log('   ✅ Synchronous session invoked and responded successfully.\n');

    // ── Test 2: check_inbox for Parent ──────────────────────────────
    console.log('2️⃣ Testing checkInbox for coordinator session...');
    const coordinatorInbox = await sessionManager.checkInbox('coordinator-session-1', false);
    assert.ok(coordinatorInbox.length >= 1, 'Coordinator inbox should have received the specialist reply');
    assert.strictEqual(coordinatorInbox[0].sender_session_id, syncSession.session_id);
    assert.ok(coordinatorInbox[0].content.includes('Analysis complete'));
    console.log('   ✅ Coordinator inbox received specialist deliverable.\n');

    // ── Test 3: invoke_session (Asynchronous background delegation) ─
    console.log('3️⃣ Testing invokeSession with asynchronous execution (background worker)...');
    const asyncSession = await sessionManager.invokeSession({
      name: 'CodeArchitect',
      role: 'Software Architecture Specialist',
      system_prompt: 'You design modular software architectures.',
      provider: 'mock',
      model: 'gemini-3.8-flash-high',
      initial_message: 'Draft UML system diagram',
      await_response: false,
      parent_session_id: 'coordinator-session-1',
    });

    assert.ok(asyncSession.session_id, 'Async Session ID must be generated');
    assert.strictEqual(asyncSession.status, 'running');

    const waitedAsync = await sessionManager.waitForInbox('coordinator-session-1', 5000, true);
    assert.strictEqual(waitedAsync.timed_out, false);
    assert.ok(waitedAsync.messages.length >= 1, 'Coordinator should receive async deliverable via waitForInbox');
    console.log('   ✅ Asynchronous background session executed and reported to inbox.\n');

    // ── Test 4: send_session_message ────────────────────────────────
    console.log('4️⃣ Testing sendSessionMessage (follow-up task to child session)...');
    const reply = await sessionManager.sendSessionMessage({
      sender_session_id: 'coordinator-session-1',
      target_session_id: syncSession.session_id,
      content: 'Now check src/server.ts for exposed tokens',
      await_response: true,
    });

    assert.strictEqual(reply.success, true);
    assert.ok(reply.response?.includes('exposed tokens'));
    console.log('   ✅ Follow-up message processed and response received.\n');

    // ── Test 4b: Concurrent turn serialization & waitForInbox spurious-event immunity ──
    console.log('4️⃣b Testing concurrent turn serialization & waitForInbox inbox-only wakeup...');
    const concurrentReplies = await Promise.all([
      sessionManager.sendSessionMessage({
        sender_session_id: 'coordinator-session-1',
        target_session_id: syncSession.session_id,
        content: 'Concurrent turn A',
        await_response: true,
      }),
      sessionManager.sendSessionMessage({
        sender_session_id: 'coordinator-session-1',
        target_session_id: syncSession.session_id,
        content: 'Concurrent turn B',
        await_response: true,
      }),
    ]);
    assert.ok(concurrentReplies[0].response?.includes('Concurrent turn A'));
    assert.ok(concurrentReplies[1].response?.includes('Concurrent turn B'));

    // saveAgentMessage (isInbox: false) must NOT falsely wake waitForInbox
    const inboxProbeId = 'spurious-probe-session';
    const waitPromise = sessionManager.waitForInbox(inboxProbeId, 120, true);
    await storage.saveAgentMessage(inboxProbeId, inboxProbeId, { role: 'user', content: 'transcript only' });
    const spuriousResult = await waitPromise;
    assert.strictEqual(spuriousResult.timed_out, true);
    assert.strictEqual(spuriousResult.messages.length, 0);

    // Atomic checkInbox must not double-deliver
    await storage.sendInboxMessage({
      sender_session_id: syncSession.session_id,
      recipient_session_id: inboxProbeId,
      content: 'once-only',
      message_type: 'text',
    });
    const [claim1, claim2] = await Promise.all([
      sessionManager.checkInbox(inboxProbeId, true, true),
      sessionManager.checkInbox(inboxProbeId, true, true),
    ]);
    assert.strictEqual(claim1.length + claim2.length, 1, 'atomic claim must deliver message exactly once');
    console.log('   ✅ Concurrent turn queue, waitForInbox filtering, and atomic inbox claim verified.\n');

    // ── Test 5: list_sessions hierarchy ─────────────────────────────
    console.log('5️⃣ Testing listSessions with filters...');
    const allSessions = await sessionManager.listSessions();
    assert.ok(allSessions.length >= 2, 'Should list at least two sessions');

    const myChildren = await sessionManager.listSessions('coordinator-session-1', 'my_children');
    assert.ok(myChildren.length >= 2, 'Should list both child sessions');
    console.log(`   ✅ Mesh listing verified (${allSessions.length} total sessions tracked).\n`);

    // ── Test 6: get_session_transcript ──────────────────────────────
    console.log('6️⃣ Testing getSessionTranscript...');
    const transcript = await sessionManager.getSessionTranscript(syncSession.session_id);
    assert.strictEqual(transcript.session?.name, 'SecurityAuditor');
    assert.ok(transcript.messages.length >= 2, 'Should have multiple recorded messages');
    console.log(`   ✅ Transcript retrieved with ${transcript.messages.length} messages.\n`);

    // ── Test 7: pause_session and resume_session ─────────────────────
    console.log('7️⃣ Testing pauseSession and resumeSession flow control...');
    await sessionManager.pauseSession(asyncSession.session_id);
    const pausedList = await sessionManager.listSessions();
    const pausedSession = pausedList.find((s) => s.id === asyncSession.session_id);
    assert.strictEqual(pausedSession?.status, 'paused');

    let pauseErrorCaught = false;
    try {
      await sessionManager.sendSessionMessage({
        target_session_id: asyncSession.session_id,
        content: 'Should not execute while paused',
      });
    } catch {
      pauseErrorCaught = true;
    }
    assert.ok(pauseErrorCaught, 'Sending message to paused session must throw error');

    await sessionManager.resumeSession(asyncSession.session_id);
    const resumedList = await sessionManager.listSessions();
    const resumedSession = resumedList.find((s) => s.id === asyncSession.session_id);
    assert.strictEqual(resumedSession?.status, 'idle');

    // Resuming an already-idle session must reject
    await assert.rejects(sessionManager.resumeSession(asyncSession.session_id), /not paused/);
    console.log('   ✅ Session pausing and resuming state machine verified.\n');

    // ── Test 8: broadcastMessage ────────────────────────────────────
    console.log('8️⃣ Testing broadcastMessage across active child sessions...');
    const broadcastResult = await sessionManager.broadcastMessage({
      sender_session_id: 'coordinator-session-1',
      parent_session_id: 'coordinator-session-1',
      content: 'PRIORITY ALERT: All agents pause local modifications and commit changes.',
    });

    assert.strictEqual(broadcastResult.broadcast_count, 2);
    console.log(`   ✅ Directive broadcast to ${broadcastResult.broadcast_count} child sessions.\n`);

    // ── Test 9: Model Tiering & allowed_tools persistence across resurrection ──
    console.log('9️⃣ Testing Model Tiering (fast/balanced/heavy), agent_preset, & allowed_tools resurrection...');
    providerRegistry.register('agy_claude', mockProvider);
    const fastResearcher = await sessionManager.invokeSession({
      agent_preset: 'researcher',
      tier: 'fast',
      initial_message: 'Scan README headings quickly',
      await_response: true,
      parent_session_id: 'coordinator-session-1',
    });
    assert.strictEqual(fastResearcher.tier, 'fast');
    assert.strictEqual(fastResearcher.model, 'gemini-4-carbon-low');
    assert.ok((fastResearcher.context_tokens_used ?? 0) > 0, 'Should track isolated context tokens used');

    const restricted = await sessionManager.invokeSession({
      name: 'ReadOnlyScout',
      provider: 'mock',
      allowed_tools: ['fs_read'],
      initial_message: 'Read-only check',
      await_response: true,
      parent_session_id: 'coordinator-session-1',
    });
    sessionManager.pruneInactiveSessions(0, 0);
    const afterEvict = await sessionManager.sendSessionMessage({
      target_session_id: restricted.session_id,
      content: 'Follow-up after eviction',
      await_response: true,
    });
    assert.strictEqual(afterEvict.success, true);
    const dbRestricted = await storage.getSession(restricted.session_id);
    assert.deepStrictEqual(dbRestricted?.allowed_tools, ['fs_read']);

    const heavyAuditor = await sessionManager.invokeSession({
      agent_preset: 'reviewer',
      tier: 'heavy',
      initial_message: 'Perform deep architectural review',
      await_response: true,
      parent_session_id: 'coordinator-session-1',
    });
    assert.strictEqual(heavyAuditor.tier, 'heavy');
    assert.strictEqual(heavyAuditor.provider, 'agy_claude');
    assert.strictEqual(heavyAuditor.model, 'claude-sonnet-5-5-high');
    console.log('   ✅ Tier routing, preset spawning, and allowed_tools persistence verified.\n');

    // ── Test 10: Recursive Sub-Session Spawning (Child spawns Grandchild) ──
    console.log('🔟 Testing Recursive Sub-Session Spawning (mesh_invoke_session)...');
    let parentTurn = 0;
    const recursiveProvider: LLMProvider = {
      name: 'recursive-mock',
      async complete(messages: ChatMessage[]) {
        const last = messages[messages.length - 1];
        if (last.role === 'user' && last.content.includes('Coordinate module scan') && parentTurn === 0) {
          parentTurn++;
          return {
            content: 'Spinning up a fast helper sub-session with its own isolated context window...',
            tool_calls: [
              {
                id: 'call_sub_1',
                name: 'mesh_invoke_session',
                arguments: {
                  name: 'FastFileScanner',
                  role: 'Fast File Explorer',
                  tier: 'fast',
                  initial_message: 'Read and summarize 50 files in src/ and return a 1-line digest',
                  await_response: true,
                },
              },
            ],
            finish_reason: 'tool_calls',
          };
        }
        if (last.role === 'tool') {
          const subResult = JSON.parse(last.content);
          return {
            content: `LeadArchitect synthesized grandchild (${subResult.name}, model=${subResult.model}, depth=${subResult.depth}) result: ${subResult.response}`,
            finish_reason: 'stop',
          };
        }
        return {
          content: `Grandchild digested 50 files in isolated context: "${last.content}"`,
          finish_reason: 'stop',
        };
      },
      async healthCheck() {
        return true;
      },
    };
    providerRegistry.register('recursive', recursiveProvider);

    const leadSession = await sessionManager.invokeSession({
      name: 'LeadArchitect',
      role: 'Principal Architect',
      provider: 'recursive',
      tier: 'heavy',
      initial_message: 'Coordinate module scan using a fast helper session',
      await_response: true,
      parent_session_id: 'coordinator-session-1',
    });
    assert.ok(leadSession.response?.includes('FastFileScanner'), 'Lead session should receive grandchild response');
    assert.ok(leadSession.response?.includes('depth=1'), 'Grandchild depth must be 1');
    console.log('   ✅ Child session autonomously spawned a fast grandchild session in a separate context window.\n');

    // ── Test 11: Parallel Multi-Session Fan-Out & Context Firewall Stats ──
    console.log('1️⃣1️⃣ Testing invokeSessionsParallel (N x Context Window Multiplication)...');
    const parallelOut = await sessionManager.invokeSessionsParallel({
      parent_session_id: 'coordinator-session-1',
      await_all: true,
      sessions: [
        { name: 'WorkerA', tier: 'fast', initial_message: 'Analyze module A in isolated context' },
        { name: 'WorkerB', tier: 'fast', initial_message: 'Analyze module B in isolated context' },
        { name: 'WorkerC', tier: 'balanced', initial_message: 'Synthesize API contracts for C' },
      ],
    });
    assert.strictEqual(parallelOut.spawned_count, 3);
    assert.strictEqual(parallelOut.succeeded_count, 3);
    assert.strictEqual(parallelOut.failed_count, 0);
    assert.ok(parallelOut.total_context_tokens_used > 0);
    assert.ok(parallelOut.results.every((r) => r.status === 'completed'));

    const stats = await sessionManager.getMeshStats();
    assert.ok(stats.total_isolated_context_tokens > 0);
    assert.ok(stats.effective_context_multiplier >= 1);
    console.log(
      `   ✅ Parallel fan-out complete (${parallelOut.spawned_count} isolated sessions, ${stats.total_isolated_context_tokens} total tokens, ${stats.effective_context_multiplier}x context multiplier).\n`,
    );

    // ── Test 12: Event-driven waitForInbox ──────────────────────────
    console.log('1️⃣2️⃣ Testing event-driven waitForInbox...');
    const waitParent = 'wait-parent-session';
    void sessionManager.invokeSession({
      name: 'AsyncDeliverer',
      tier: 'fast',
      parent_session_id: waitParent,
      initial_message: 'Deliver background report',
      await_response: false,
    });
    const waited = await sessionManager.waitForInbox(waitParent, 5000, true);
    assert.strictEqual(waited.timed_out, false);
    assert.ok(waited.messages.length >= 1);
    console.log('   ✅ Event-driven waitForInbox woke immediately on background session completion.\n');

    // ── Test 13: terminate_session and killAllSessions ──────────────
    console.log('1️⃣3️⃣ Testing session termination and emergency shutdown...');
    await sessionManager.terminateSession(syncSession.session_id);
    const afterTermList = await sessionManager.listSessions();
    const termSession = afterTermList.find((s) => s.id === syncSession.session_id);
    assert.strictEqual(termSession?.status, 'terminated');

    await assert.rejects(sessionManager.pauseSession(syncSession.session_id), /terminated/);
    await assert.rejects(sessionManager.resumeSession(syncSession.session_id), /terminated/);

    const killResult = await sessionManager.killAllSessions();
    assert.ok(killResult.terminated_count >= 1, 'Should terminate remaining sessions');
    console.log(`   ✅ Teardown complete. (${killResult.terminated_count} sessions killed).\n`);

    // ── Test 14: AgyProvider multi-model quota fallback & alias normalization ──
    console.log('1️⃣4️⃣ Testing AgyProvider multi-model quota fallback & cooldown rotation...');
    AgyProvider.resetCooldowns();
    const agy = new AgyProvider('agy_test', { defaultModel: 'claude-sonnet-5-5-high' });
    assert.strictEqual(agy.normalizeModelName('claude-sonnet-4-6'), 'claude-sonnet-5-5-high');
    assert.strictEqual(agy.normalizeModelName('gemini-3.8-flash-lite'), 'gemini-4-carbon-low');
    assert.strictEqual(agy.normalizeModelName('gemini-3.8-flash-high'), 'gemini-4-carbon-high');
    assert.strictEqual(agy.normalizeModelName('gemini-4-argon-high'), 'gemini-4-neon-high');

    const heavyChain = agy.getCandidateModels('claude-sonnet-4-6');
    assert.strictEqual(heavyChain[0], 'claude-sonnet-5-5-high');
    assert.ok(heavyChain.includes('claude-opus-5-5-high'));
    assert.ok(heavyChain.includes('gemini-4-neon-high'));
    assert.ok(heavyChain.includes('gemini-4-carbon-high'));
    assert.ok(heavyChain.includes('gemini-4-hydrogen-high'));

    AgyProvider.markModelExhausted('claude-sonnet-5-5-high');
    const rotatedChain = agy.getCandidateModels('claude-sonnet-4-6');
    assert.notStrictEqual(rotatedChain[0], 'claude-sonnet-5-5-high');
    assert.strictEqual(rotatedChain[0], 'claude-opus-5-5-high');

    const fastChain = agy.getCandidateModels('gemini-3.8-flash-lite');
    assert.strictEqual(fastChain[0], 'gemini-4-carbon-low');
    assert.ok(fastChain.includes('gemini-4-hydrogen-low'));

    const internalAgy = agy as unknown as { isQuotaOrModelError(errText: string): boolean };
    assert.strictEqual(
      internalAgy.isQuotaOrModelError('error: invalid model selection: model gemini-3.8-flash-low is not recognized as a known model'),
      true,
    );
    assert.strictEqual(
      internalAgy.isQuotaOrModelError('invalid model selection (--model "x")'),
      true,
    );

    AgyProvider.resetCooldowns();
    console.log('   ✅ Multi-model fallback chain, cooldown skipping, and alias normalization verified.\n');

    console.log('🎉 ALL CROSS-SESSION AGENT MESH INTEGRATION TESTS PASSED!\n');
  } finally {
    await storage.close().catch(() => {});
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

runSessionMeshTests().catch((err) => {
  console.error('❌ Test failed with error:', err);
  process.exit(1);
});
