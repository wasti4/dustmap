import { readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

// Use the same TypeScript bundler as the app. No Electron or live volumes needed.
const tests = readdirSync('tests').filter((file) => file.endsWith('.test.ts'));
const outdir = 'node_modules/.cache/dustmap-tests';
await build({
  entryPoints: tests.map((file) => 'tests/' + file),
  outdir,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  bundle: true,
});
execFileSync(process.execPath, ['--test', ...tests.map((file) => file.replace(/\.ts$/, '.js'))], { cwd: outdir, stdio: 'inherit' });
