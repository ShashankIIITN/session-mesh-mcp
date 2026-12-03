import assert from 'node:assert';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { expandHome, isPathInside, validateWorkspacePath } from '../src/utils/path-utils.js';
import { PolicyEngine } from '../src/orchestrator/policy-engine.js';
import { fsTools } from '../src/builtin-tools/fs-tools.js';
import {
  findAgyBinaryPath,
  isAgyAvailable,
  isExecutableFile,
  searchPath,
} from '../src/inference/providers/agy-provider.js';

console.log('🧭 Cross-platform path utility tests (' + process.platform + ')\n');

const tmp = mkdtempSync(path.join(os.tmpdir(), 'orch-paths-'));
const work = path.join(tmp, 'work');
const sibling = path.join(tmp, 'work-secret');
mkdirSync(work);
mkdirSync(sibling);
writeFileSync(path.join(sibling, 'secret.txt'), 'nope');
writeFileSync(path.join(work, 'ok.txt'), 'ok');
writeFileSync(path.join(work, '..env'), 'DOTDOT');

try {
  // 1. ~ expansion
  assert.strictEqual(expandHome('~'), os.homedir());
  assert.strictEqual(expandHome('~/x'), path.join(os.homedir(), 'x'));
  assert.strictEqual(expandHome('/abs/path'), '/abs/path');
  console.log('1️⃣ expandHome ✅');

  // 2. containment, including sibling-prefix bypass and ..env legitimate filename
  assert.ok(isPathInside(path.join(work, 'ok.txt'), work));
  assert.ok(isPathInside(path.join(work, '..env'), work), 'filename starting with .. must be allowed inside workspace');
  assert.ok(isPathInside(work, work));
  assert.ok(!isPathInside(sibling, work), 'sibling with shared prefix must be rejected');
  assert.ok(!isPathInside(path.join(work, '..', 'work-secret'), work));
  console.log('2️⃣ isPathInside (prefix bypass blocked & ..env allowed) ✅');

  // 3. validateWorkspacePath + UNC/ADS/null-byte rejection + fs_delete root guard
  assert.ok(validateWorkspacePath('ok.txt', work).endsWith('ok.txt'));
  assert.throws(() => validateWorkspacePath('../work-secret/secret.txt', work));
  assert.throws(() => validateWorkspacePath(sibling, work));
  assert.throws(() => validateWorkspacePath('\\\\evil-host\\share\\file.txt', work), /UNC/);
  assert.throws(() => validateWorkspacePath('bad\0file.txt', work), /null byte/);
  if (process.platform === 'win32') {
    assert.throws(() => validateWorkspacePath('ok.txt:hiddenstream', work), /alternate data stream/i);
  }
  const fsDelete = fsTools.find((t) => t.name === 'fs_delete')!;
  const delRoot = await fsDelete.execute({ path: '.' }, {
    workspace_path: work,
    safety_mode: 'autonomous',
    job_id: 't',
    agent_id: 't',
  });
  assert.strictEqual(delRoot.success, false);
  assert.match(delRoot.error ?? '', /workspace root/);
  console.log('3️⃣ validateWorkspacePath & fs_delete root protection ✅');

  // 4. symlink & dangling symlink escape (skipped where symlinks need privileges)
  try {
    symlinkSync(sibling, path.join(work, 'link'), 'dir');
    assert.throws(() => validateWorkspacePath('link/secret.txt', work), 'symlink escape must be blocked');

    symlinkSync(path.join(sibling, 'does-not-exist-yet.txt'), path.join(work, 'dangling-link'), 'file');
    assert.throws(
      () => validateWorkspacePath('dangling-link', work),
      'dangling symlink targeting outside workspace must be blocked',
    );
    console.log('4️⃣ symlink & dangling symlink escape blocked ✅');
  } catch (err: any) {
    if (err?.code === 'EPERM' || err?.code === 'EACCES') console.log('4️⃣ symlink test skipped (no privilege)');
    else throw err;
  }

  // 5. PolicyEngine: sibling rejection, safety ceiling, and Unix drive root handling
  const policy = new PolicyEngine({
    default_safety_mode: 'safe',
    allowed_workspaces: process.platform === 'win32' ? [work] : [work, 'D:/', 'C:/'],
    allow_safety_escalation: false,
  });
  assert.ok(policy.isPathAllowed(path.join(work, 'ok.txt')));
  assert.ok(!policy.isPathAllowed(sibling));
  if (process.platform !== 'win32') {
    assert.ok(!policy.isPathAllowed('/etc'), 'D:/ and C:/ must not widen access on Unix');
  }
  assert.throws(() => policy.getEffectiveSafetyMode('autonomous'), /Safety escalation blocked/);
  assert.strictEqual(policy.getEffectiveSafetyMode('safe'), 'safe');
  console.log('5️⃣ PolicyEngine ✅');

  // 6. agy binary discovery never throws, returns a string, and ignores directory collisions on PATH
  assert.strictEqual(typeof findAgyBinaryPath(), 'string');
  assert.strictEqual(typeof isAgyAvailable(), 'boolean');
  const fakePathDir = path.join(tmp, 'fake-bin');
  mkdirSync(fakePathDir);
  mkdirSync(path.join(fakePathDir, 'agy'));
  mkdirSync(path.join(fakePathDir, 'agy.exe'));
  assert.strictEqual(isExecutableFile(path.join(fakePathDir, 'agy')), false, 'directory must not be treated as executable file');
  assert.strictEqual(isExecutableFile(path.join(fakePathDir, 'agy.exe')), false, 'directory named agy.exe must not be treated as file');
  const origPath = process.env.PATH;
  const origAgyBin = process.env.AGY_BIN_PATH;
  try {
    delete process.env.AGY_BIN_PATH;
    process.env.PATH = fakePathDir;
    assert.strictEqual(searchPath('agy'), undefined, 'searchPath must ignore directory collisions');
  } finally {
    process.env.PATH = origPath;
    if (origAgyBin !== undefined) process.env.AGY_BIN_PATH = origAgyBin;
  }
  console.log('6️⃣ agy binary discovery & directory collision guard ✅');

  console.log('\n🎉 PATH UTILITY TESTS PASSED\n');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
