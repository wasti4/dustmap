import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanupKind } from '../shared/cache';
import type { DeleteMode, OpResult } from '../shared/types';

const systemDrive = (process.env.SystemDrive || 'C:').toUpperCase();
const home = os.homedir().toLowerCase();
const sysRoot = (process.env.SystemRoot || `${systemDrive}\\Windows`).toLowerCase();
const sd = systemDrive.toLowerCase();
const exact = new Set(
  [
    sysRoot,
    `${sd}\\program files`,
    `${sd}\\program files (x86)`,
    `${sd}\\programdata`,
    `${sd}\\users`,
    `${sd}\\$recycle.bin`,
    `${sd}\\system volume information`,
    `${sd}\\recovery`,
    `${sd}\\boot`,
    home,
    path.join(home, 'appdata'),
    path.join(home, 'appdata', 'local'),
    path.join(home, 'appdata', 'roaming'),
    path.join(home, 'appdata', 'locallow'),
    path.join(home, 'documents'),
    path.join(home, 'desktop'),
    path.join(home, 'downloads'),
    path.join(home, 'pictures'),
    path.join(home, 'music'),
    path.join(home, 'videos'),
    path.join(home, 'onedrive'),
  ].map((x) => x.toLowerCase()),
);

/** Paths that must never be deleted from inside the app, whatever the UI says. */
function protectedReason(p: string): string | null {
  if (!path.isAbsolute(p)) return 'relative-path';
  const resolved = path.resolve(p);
  if (resolved === path.parse(resolved).root) return 'drive-root';
  const n = resolved.replace(/[\\/]+$/, '').toLowerCase();
  if (/^[a-z]:$/.test(n) || n.startsWith('\\\\?\\') || n.length < 4) return 'drive-root';
  if (exact.has(n)) return 'protected-folder';
  if (n.startsWith(sysRoot + '\\') && n !== sysRoot + '\\temp' && !n.startsWith(sysRoot + '\\temp\\')) return 'windows';
  const base = path.basename(n);
  if (/^[a-z]:\\[^\\]+$/.test(n) && ['pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'bootmgr'].includes(base)) return 'system-file';
  return null;
}

/** Windows can mark files read-only. Never retry recursively or follow a link. */
async function unlink(p: string, step: () => void): Promise<boolean> {
  try {
    await fs.promises.unlink(p);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM') {
      try {
        await fs.promises.rm(p, { force: true });
        return true;
      } catch {
        return false;
      }
    }
    return code === 'ENOENT';
  } finally {
    step();
  }
}

/** Split a fixed budget among siblings so deep trees cannot multiply concurrency. */
async function removeEntry(p: string, step: () => void, keepRoot = false, lanes = 4): Promise<boolean> {
  let countRoot = !keepRoot;
  try {
    const stat = await fs.promises.lstat(p);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      if (keepRoot) return false;
      countRoot = false;
      return unlink(p, step);
    }

    const entries = await fs.promises.readdir(p, { withFileTypes: true });
    let complete = true;
    const batch: Promise<boolean>[] = [];
    const dirs: string[] = [];
    for (const entry of entries) {
      const child = path.join(p, entry.name);
      if (entry.isFile()) batch.push(unlink(child, step));
      else dirs.push(child);
      if (batch.length === 16 * lanes) {
        if ((await Promise.all(batch)).includes(false)) complete = false;
        batch.length = 0;
      }
    }
    if (batch.length && (await Promise.all(batch)).includes(false)) complete = false;

    const width = Math.min(lanes, dirs.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < dirs.length) {
        if (!(await removeEntry(dirs[cursor++], step, false, Math.floor(lanes / width)))) complete = false;
      }
    };
    await Promise.all(Array.from({ length: width }, worker));
    if (complete && !keepRoot) await fs.promises.rmdir(p);
    return complete;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  } finally {
    if (countRoot) step();
  }
}

export async function cleanupPaths(
  paths: string[],
  mode: DeleteMode,
  progress: (processed: number) => void,
  trash?: (path: string) => Promise<void>,
): Promise<OpResult> {
  const result: OpResult = { ok: [], failed: [] };
  let processed = 0;
  const step = () => progress(++processed);
  for (const p of paths) {
    const reason = protectedReason(p);
    if (reason) {
      result.failed.push({ path: p, error: reason });
      step();
      continue;
    }
    try {
      if (mode === 'trash' && trash) {
        await trash(p);
      } else if (mode === 'contents') {
        if (!cleanupKind(p) || (await fs.promises.realpath(p)).toLowerCase() !== path.resolve(p).toLowerCase()) {
          throw new Error('protected-folder');
        }
        if (!(await removeEntry(p, step, true))) throw new Error('in-use');
      } else if (mode === 'permanent') {
        if (!(await removeEntry(p, step))) throw new Error('in-use');
      } else {
        throw new Error('unsupported-mode');
      }
      result.ok.push(p);
    } catch (error) {
      result.failed.push({ path: p, error: String((error as Error).message ?? error) });
    }
    if (mode === 'trash') step();
  }
  return result;
}
