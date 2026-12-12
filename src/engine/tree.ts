// Compact, mutable file tree stored as a struct of typed arrays.
// Millions of nodes fit in a few hundred MB, and every query walks plain
// integer links (first child / next sibling) instead of JS objects.
import { Cat, NF } from '../shared/types';
import { ctxCat } from './classify';

export const F_USED = NF.USED;
export const F_DIR = NF.DIR;
export const F_LINK = NF.LINK;
export const F_ERR = NF.ERR;
export const F_HIDDEN = NF.HIDDEN;
export const F_SYSTEM = NF.SYSTEM;
export const F_DEL = NF.DELETED;

export class Tree {
  cap = 0;
  n = 0;
  root = -1;
  /** Browsing results expire on structural edits and refreshed metadata. */
  revision = 0;

  parent = new Int32Array(0);
  first = new Int32Array(0);
  next = new Int32Array(0);
  flags = new Uint8Array(0);
  /** Category for files; dominant category for directories. */
  cat = new Uint8Array(0);
  /** Classification context for directories (see classify.ts). */
  ctx = new Uint8Array(0);
  size = new Float64Array(0);
  alloc = new Float64Array(0);
  mtime = new Uint32Array(0);
  atime = new Uint32Array(0);
  ctime = new Uint32Array(0);
  // Aggregates over the subtree (equal to own values for files).
  aSize = new Float64Array(0);
  aAlloc = new Float64Array(0);
  aFiles = new Uint32Array(0);
  aDirs = new Uint32Array(0);
  aLast = new Uint32Array(0);
  names: string[] = [];

  constructor(capacity = 1 << 16, private readonly separator = '\\') {
    this.resize(capacity);
  }

  resize(cap: number) {
    type Arr = Int32Array | Uint8Array | Uint32Array | Float64Array;
    const grow = <A extends Arr>(old: A, fill?: number): A => {
      const a = new (old.constructor as new (n: number) => A)(cap);
      a.set((old.length > cap ? old.subarray(0, cap) : old) as never);
      if (fill !== undefined && cap > old.length) a.fill(fill, old.length);
      return a;
    };
    this.parent = grow(this.parent, -1);
    this.first = grow(this.first, -1);
    this.next = grow(this.next, -1);
    this.flags = grow(this.flags);
    this.cat = grow(this.cat);
    this.ctx = grow(this.ctx);
    this.size = grow(this.size);
    this.alloc = grow(this.alloc);
    this.mtime = grow(this.mtime);
    this.atime = grow(this.atime);
    this.ctime = grow(this.ctime);
    this.aSize = grow(this.aSize);
    this.aAlloc = grow(this.aAlloc);
    this.aFiles = grow(this.aFiles);
    this.aDirs = grow(this.aDirs);
    this.aLast = grow(this.aLast);
    this.cap = cap;
  }

  /** Drops spare capacity left by doubling (call once a scan is complete). */
  compact() {
    if (this.cap > this.n + 1024) this.resize(this.n + 1024);
  }

  /** Appends a node and links it as the first child of `parent`. */
  add(parent: number, name: string, flags: number): number {
    this.revision++;
    if (this.n >= this.cap) this.resize(Math.max(1024, this.cap * 2));
    const id = this.n++;
    this.parent[id] = parent;
    this.first[id] = -1;
    this.flags[id] = flags | F_USED;
    this.names[id] = name;
    if (parent >= 0) {
      this.next[id] = this.first[parent];
      this.first[parent] = id;
    } else {
      this.next[id] = -1;
    }
    return id;
  }

  /** Links an already-populated slot (used by the MFT reader). */
  link(id: number, parent: number) {
    this.revision++;
    this.parent[id] = parent;
    this.next[id] = this.first[parent];
    this.first[parent] = id;
  }

  isDir(id: number) {
    return (this.flags[id] & F_DIR) !== 0;
  }

  alive(id: number) {
    return id >= 0 && id < this.n && (this.flags[id] & (F_USED | F_DEL)) === F_USED;
  }

  path(id: number): string {
    const parts: string[] = [];
    for (let p = id; p >= 0; p = this.parent[p]) {
      parts.push(this.names[p]);
      if (p === this.root) break;
    }
    parts.reverse();
    let out = parts[0] ?? '';
    for (let i = 1; i < parts.length; i++) {
      out += (out.endsWith(this.separator) ? '' : this.separator) + parts[i];
    }
    return out;
  }

  depthOf(id: number): number {
    let d = 0;
    for (let p = id; p >= 0 && p !== this.root; p = this.parent[p]) d++;
    return d;
  }

  childIds(id: number): number[] {
    const out: number[] = [];
    for (let c = this.first[id]; c !== -1; c = this.next[c]) out.push(c);
    return out;
  }

  /** Post-order aggregation of sizes, counts, last-used time and dominant category. */
  aggregate(from = this.root) {
    if (!this.alive(from)) return;
    this.revision++;
    const { first, next, parent, flags, aSize, aAlloc, aFiles, aDirs, aLast, size, alloc } = this;
    // Parent links let us walk back up without a scan-sized scratch array.
    let id = from;
    for (;;) {
      while (first[id] !== -1) id = first[id];
      for (;;) {
        if (flags[id] & F_DIR) {
          this.aggregateDir(id);
        } else {
          aSize[id] = size[id];
          aAlloc[id] = alloc[id];
          aFiles[id] = flags[id] & F_LINK ? 0 : 1;
          aDirs[id] = 0;
          aLast[id] = Math.max(this.atime[id], this.mtime[id], this.ctime[id]);
        }
        if (id === from) return;
        if (next[id] !== -1) break;
        id = parent[id];
      }
      id = next[id];
    }
  }

  private aggregateDir(id: number) {
    const { first, next, flags, aSize, aAlloc, aFiles, aDirs, aLast, cat } = this;
    let s = this.size[id];
    let a = this.alloc[id];
    let f = 0;
    let d = 0;
    let last = 0;
    let best = -1;
    for (let c = first[id]; c !== -1; c = next[c]) {
      s += aSize[c];
      a += aAlloc[c];
      f += aFiles[c];
      d += aDirs[c] + (flags[c] & F_DIR ? 1 : 0);
      if (aLast[c] > last) last = aLast[c];
      if (best < 0 || aAlloc[c] > aAlloc[best]) best = c;
    }
    aSize[id] = s;
    aAlloc[id] = a;
    aFiles[id] = f;
    aDirs[id] = d;
    aLast[id] = last || Math.max(this.mtime[id], this.ctime[id]);
    const fallback = ctxCat(this.ctx[id]);
    cat[id] = best >= 0 && aAlloc[best] > 0 ? cat[best] : fallback >= 0 ? fallback : Cat.other;
  }

  /** Refreshes the parent folders of a rescanned node. */
  refreshAncestors(id: number) {
    this.revision++;
    for (let p = this.parent[id]; p >= 0; p = this.parent[p]) this.aggregateDir(p);
  }

  remove(id: number) {
    this.removeMany([id]);
  }

  /** Unlink and re-aggregate each affected directory just once per cleanup. */
  removeMany(ids: readonly number[]) {
    const { parent, first, next, flags } = this;
    const changed = new Set<number>();
    for (const id of ids) {
      if (!this.alive(id) || id === this.root || parent[id] < 0) continue;
      this.markDeleted(id);
      for (let p = parent[id]; p >= 0 && !changed.has(p); p = parent[p]) changed.add(p);
    }
    if (!changed.has(this.root)) return;

    // Walk only affected branches. A selected ancestor subsumes any selected descendants.
    const dirs = [this.root];
    for (let i = 0; i < dirs.length; i++) {
      const p = dirs[i];
      let prev = -1;
      for (let c = first[p]; c !== -1; c = next[c]) {
        if (flags[c] & F_DEL) {
          if (prev === -1) first[p] = next[c];
          else next[prev] = next[c];
        } else {
          prev = c;
          if (flags[c] & F_DIR && changed.has(c)) dirs.push(c);
        }
      }
    }
    for (let i = dirs.length - 1; i >= 0; i--) this.aggregateDir(dirs[i]);
  }

  /** Marks a whole subtree as deleted. */
  markDeleted(id: number) {
    if (!this.alive(id)) return;
    this.revision++;
    const { flags, first, next, parent } = this;
    let c = id;
    for (;;) {
      if (!(flags[c] & F_DEL)) {
        flags[c] |= F_DEL;
        if (first[c] !== -1) {
          c = first[c];
          continue;
        }
      }
      while (c !== id && next[c] === -1) c = parent[c];
      if (c === id) return;
      c = next[c];
    }
  }
}
