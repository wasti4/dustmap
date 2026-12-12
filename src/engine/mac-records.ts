import { Cat } from '../shared/types';
import { dirContext, fileCategory } from './classify';
import { Tree, F_DIR, F_ERR, F_HIDDEN, F_LINK } from './tree';
import type { WalkStats } from './walk';

type Entry = [parent: number, depth: number, kind: 0 | 1 | 2, name: string, size: number, alloc: number,
  modified: number, accessed: number, created: number, hardLink?: string];

export function macEntries(tree: Tree, baseDepth: number, stats: WalkStats) {
  const hardLinks = new Set<string>();
  return (parent: number, depth: number, kind: 0 | 1 | 2, name: string, size: number, alloc: number,
      modified: number, accessed: number, created: number, hardLink?: string) => {
    const flags = (kind === 1 ? F_DIR : kind === 2 ? F_LINK : 0) | (name.startsWith('.') ? F_HIDDEN : 0);
    const id = tree.add(parent, name, flags);
    const ctx = tree.ctx[parent];
    const lower = name.toLowerCase();
    tree.mtime[id] = Math.max(0, modified);
    tree.atime[id] = Math.max(0, accessed);
    tree.ctime[id] = Math.max(0, created);
    if (kind === 1) {
      const parentName = tree.names[parent];
      const base = depth === 0 ? parentName.slice(parentName.lastIndexOf('/') + 1) : parentName;
      tree.ctx[id] = dirContext(ctx, lower, baseDepth + depth + 1, base.toLowerCase(), 'darwin');
      const cc = tree.ctx[id] & 15;
      tree.cat[id] = cc ? cc - 1 : Cat.other;
      stats.dirs++;
    } else if (kind === 0) {
      if (hardLink) {
        if (hardLinks.has(hardLink)) alloc = 0;
        else hardLinks.add(hardLink);
      }
      tree.size[id] = size;
      tree.alloc[id] = alloc;
      const category = fileCategory(ctx, lower, size, baseDepth + depth === 0, 'darwin');
      tree.cat[id] = category;
      stats.files++;
      stats.bytes += alloc;
      stats.cats[category] += alloc;
    } else tree.cat[id] = Cat.other;
    return id;
  };
}

export function markError(tree: Tree, id: number, stats: WalkStats) {
  tree.flags[id] |= F_ERR;
  stats.errors++;
}

/** One complete JSON line from mac-walker, shared by Electron and the Web Worker. */
export function macDecoder(tree: Tree, startId: number, baseDepth: number, stats: WalkStats) {
  const add = macEntries(tree, baseDepth, stats);
  const base = tree.n - 1;
  let last = startId;
  let done = false;
  return {
    consume(line: string) {
      const row = JSON.parse(line);
      if (!Array.isArray(row) || done) throw new Error('invalid Mac walker record');
      if (row.length === 2 && row[0] === 'done') {
        if (!Number.isSafeInteger(row[1]) || row[1] < 0) throw new Error('invalid bulk entry count');
        done = true;
        stats.bulkEntries = row[1];
        return;
      }
      const parent = row[0] === 0 ? startId : base + row[0];
      if (!Number.isSafeInteger(row[0]) || row[0] < 0 || !tree.alive(parent) || !tree.isDir(parent)) throw new Error('invalid parent');
      last = parent;
      if (row.length === 1) {
        markError(tree, parent, stats);
        return;
      }
      const [, depth, kind, name, size, alloc, modified, accessed, created, hardLink] = row as Entry;
      if ((row.length !== 9 && row.length !== 10) || !Number.isInteger(depth) || depth < 0 ||
          !Number.isInteger(kind) || kind < 0 || kind > 2 || typeof name !== 'string' || !name ||
          name === '.' || name === '..' || name.includes('/') || name.includes('\0') ||
          !Number.isFinite(size) || !Number.isFinite(alloc) || size < 0 || alloc < 0 ||
          !Number.isFinite(modified) || !Number.isFinite(accessed) || !Number.isFinite(created) ||
          (hardLink !== undefined && typeof hardLink !== 'string')) throw new Error('invalid Mac walker entry');
      add(parent, depth, kind, name, size, alloc, modified, accessed, created, hardLink);
    },
    ended: () => done,
    currentPath: () => tree.path(last),
  };
}
