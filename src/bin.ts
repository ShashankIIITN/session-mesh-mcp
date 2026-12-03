#!/usr/bin/env node

/**
 * Node CLI entrypoint wrapper that ensures `--experimental-sqlite` is enabled
 * on Node 22.5–22.12 before importing `dist/index.js` (which loads `node:sqlite`).
 */

import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [majorStr = '0', minorStr = '0'] = process.versions.node.split('.');
const major = Number(majorStr);
const minor = Number(minorStr);

if (!Number.isFinite(major) || !Number.isFinite(minor) || major < 22 || (major === 22 && minor < 5)) {
  process.stderr.write(
    `session-mesh-mcp requires Node.js >=22.5.0 (current: v${process.versions.node}).\n`
  );
  process.exit(1);
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const indexPath = resolve(currentDir, 'index.js');

const needsExperimentalSqliteFlag =
  major === 22 && minor < 13 && !process.execArgv.includes('--experimental-sqlite');

if (needsExperimentalSqliteFlag) {
  const child = spawn(
    process.execPath,
    ['--experimental-sqlite', '--no-warnings', indexPath, ...process.argv.slice(2)],
    { stdio: 'inherit' }
  );

  const forwardSignal = (signal: NodeJS.Signals): void => {
    if (!child.killed) {
      child.kill(signal);
    }
  };

  process.on('SIGINT', forwardSignal);
  process.on('SIGTERM', forwardSignal);

  child.on('error', (error: Error) => {
    process.stderr.write(`Failed to launch session-mesh-mcp: ${error.message}\n`);
    process.exit(1);
  });

  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    process.off('SIGINT', forwardSignal);
    process.off('SIGTERM', forwardSignal);
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
} else {
  await import(pathToFileURL(indexPath).href);
}
