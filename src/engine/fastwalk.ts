// Drives the native sc-walker helper (see src/native/sc-walker.cs) and turns
// its stream of raw FILE_FULL_DIR_INFORMATION records into tree nodes.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { Tree } from './tree';
import type { WalkStats } from './walk';
import { walkDecoder } from './records';

let cachedHelper: string | null | undefined;
export function helperPath(): string | null {
  if (cachedHelper !== undefined) return cachedHelper;
  if (process.platform !== 'win32' || process.env.SC_NO_HELPER) return (cachedHelper = null);
  const p = path.join(__dirname, 'sc-walker.exe').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  cachedHelper = fs.existsSync(p) ? p : null;
  return cachedHelper;
}

/** Resolves true when the helper finished the whole subtree. */
export function fastWalk(tree: Tree, startId: number, startPath: string, baseDepth: number, stats: WalkStats, exe: string): Promise<boolean> {
  return new Promise((resolve) => {
    const decoder = walkDecoder(tree, startId, baseDepth, stats);
    let child;
    try {
      child = spawn(exe, [startPath], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve(false);
    }
    let buf: Buffer = Buffer.alloc(0);
    const pathTimer = setInterval(() => {
      if (stats.cancelled) child.kill();
      stats.path = decoder.currentPath();
    }, 100);
    child.stdout!.on('data', (chunk: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      const o = decoder.consume(buf);
      buf = o < buf.length ? buf.subarray(o) : Buffer.alloc(0);
    });
    const done = (ok: boolean) => {
      clearInterval(pathTimer);
      resolve(ok);
    };
    child.on('error', () => done(false));
    child.on('close', () => done(decoder.ended() && !stats.cancelled));
  });
}
