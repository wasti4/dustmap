import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const electron = process.env.DUSTMAP_TEST_ELECTRON || require('electron');
if (!existsSync(electron)) throw new Error('Electron is missing. Set DUSTMAP_TEST_ELECTRON to an existing Electron executable.');

const scratch = resolve(process.env.DUSTMAP_TEST_TEMP || join(root, 'node_modules', '.cache'));
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, 'dustmap-cleanup-ui-'));

try {
  await build({
    absWorkingDir: root,
    entryPoints: ['tests/ui/cleanup.tsx'],
    outdir: dir,
    bundle: true,
    target: 'esnext',
    jsx: 'automatic',
  });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="cleanup.css"><div id="root"></div><script src="cleanup.js"></script>');

  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const result = spawnSync(electron, [join(root, 'scripts', 'test-cleanup-ui.cjs'), dir], {
    env: { ...env, TEMP: dir, TMP: dir, TMPDIR: dir },
    stdio: 'inherit',
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
