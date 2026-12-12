
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { macDecoder, macEntries, markError } from './mac-records';
import { MAC_DATA, MAC_MOUNTS, type MacScanScope } from '../platform/macos';
import type { Tree } from './tree';
import type { WalkStats } from './walk';

export function walkMacNative(tree: Tree, startId: number, baseDepth: number, scope: MacScanScope, stats: WalkStats, exe: string): Promise<boolean> {
  const decoder = macDecoder(tree, startId, baseDepth, stats);
  const trashParent = scope.volume === '/' ? '' : path.posix.dirname(scope.trashPath);
  return new Promise((resolve) => {
    const child = spawn(exe, [scope.root, trashParent], { stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let invalid = false;
    const timer = setInterval(() => {
      if (stats.cancelled) child.kill();
      stats.path = decoder.currentPath();
    }, 100);
    lines.on('line', (line) => {
      if (invalid || stats.cancelled) return;
      try {
        decoder.consume(line);
      } catch {
        invalid = true;
        child.kill();
      }
    });
    child.on('error', () => {
      clearInterval(timer);
      resolve(false);
    });
    child.on('close', (code) => {
      clearInterval(timer);
      resolve(code === 0 && decoder.ended() && !invalid && !stats.cancelled);
    });
  });
}

/** Fallback for development without a compiled helper. */
export async function walkMacPortable(tree: Tree, startId: number, baseDepth: number, scope: MacScanScope, stats: WalkStats): Promise<void> {
  const add = macEntries(tree, baseDepth, stats);
  const pending = [{ id: startId, depth: 0, full: scope.root }];
  const trashParent = scope.volume === '/' ? '' : path.posix.dirname(scope.trashPath);
  let data: (typeof pending)[number] | undefined;
  const seenData = new Set<bigint>();
  let residual = false;
  while ((pending.length || data) && !stats.cancelled) {
    if (!pending.length && data) {
      pending.push(data);
      data = undefined;
      residual = true;
    }
    const { id, depth, full } = pending.pop()!;
    stats.path = full;
    let names: string[];
    try {
      const dir = await fs.lstat(full, { bigint: true });
      if (!dir.isDirectory() || !scope.devices.has(Number(dir.dev))) continue;
      if (Number(dir.dev) === scope.dataDevice) {
        if (seenData.has(dir.ino)) continue;
        seenData.add(dir.ino);
      }
      if (scope.root === '/' && full === MAC_MOUNTS) {
        names = scope.dataDevice === undefined ? [] : ['Data'];
      } else if (full === trashParent) {
        const own = await fs.lstat(scope.trashPath).catch((e: NodeJS.ErrnoException) => {
          if (e.code === 'ENOENT') return null;
          throw e;
        });
        names = own?.isDirectory() && own.uid === process.getuid?.() ? [path.posix.basename(scope.trashPath)] : [];
      } else names = await fs.readdir(full);
    } catch {
      markError(tree, id, stats);
      continue;
    }
    for (let i = 0; i < names.length && !stats.cancelled; i += 64) {
      await Promise.all(names.slice(i, i + 64).map(async (name) => {
        const p = path.posix.join(full, name);
        if (scope.root === '/' && p === '/Volumes') return;
        try {
          const st = await fs.lstat(p, { bigint: true });
          const kind = st.isDirectory() ? 1 : st.isSymbolicLink() ? 2 : 0;
          if (!kind && !st.isFile()) return;
          if (kind === 1 && residual && Number(st.dev) === scope.dataDevice && seenData.has(st.ino)) return;
          const child = add(id, depth, kind, name, Number(st.size), Number(st.blocks) * 512,
            Number(st.mtimeMs / 1000n), Number(st.atimeMs / 1000n), Number(st.birthtimeMs / 1000n),
            st.nlink > 1n ? String(st.dev) + ':' + String(st.ino) : undefined);
          if (kind === 1) {
            const entry = { id: child, depth: depth + 1, full: p };
            if (scope.root === '/' && p === MAC_DATA) data = entry;
            else pending.push(entry);
          }
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') markError(tree, id, stats);
        }
      }));
    }
  }
}
