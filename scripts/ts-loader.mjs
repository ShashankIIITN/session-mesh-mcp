import * as moduleMod from 'node:module';

if (typeof moduleMod.registerHooks === 'function') {
  const { load, resolve } = await import('./ts-loader-hooks.mjs');
  moduleMod.registerHooks({ resolve, load });
} else if (typeof moduleMod.register === 'function') {
  moduleMod.register('./ts-loader-hooks.mjs', import.meta.url);
} else {
  throw new Error('Node.js module loader hooks are not supported in this runtime');
}
