// Shared decoder for the native walker stream and the in-process Lite scanner.
import { Cat } from '../shared/types';
import { Tree, F_DIR, F_LINK, F_ERR, F_HIDDEN, F_SYSTEM } from './tree';
import { dirContext, fileCategory } from './classify';
import type { WalkStats } from './walk';

// Keep all UTF-16 code units, including unpaired surrogates in NTFS names.
export function fileName(b: Uint8Array, offset: number, length: number) {
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(b)) return b.toString('utf16le', offset, offset + length);
  const start = b.byteOffset + offset;
  if (start % 2 === 0) return String.fromCharCode(...new Uint16Array(b.buffer, start, length / 2));
  let name = '';
  for (let i = offset; i < offset + length; i += 2) name += String.fromCharCode(b[i] | b[i + 1] << 8);
  return name;
}

const u32 = (b: Uint8Array, o: number) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
const EPOCH_DIFF = 11644473600;
const ft = (b: Uint8Array, o: number) => {
  const s = u32(b, o + 4) * 429.4967296 + u32(b, o) / 1e7 - EPOCH_DIFF;
  return s > 0 && s < 4294967295 ? Math.floor(s) : 0;
};
const u64 = (b: Uint8Array, o: number) => u32(b, o) + u32(b, o + 4) * 4294967296;

export function walkDecoder(tree: Tree, startId: number, baseDepth: number, stats: WalkStats) {
  let nodeOf = new Int32Array(1024).fill(-1);
  let depthOf = new Uint16Array(1024);
  nodeOf[0] = startId;
  depthOf[0] = baseDepth;
  const ensure = (id: number) => {
    if (id < nodeOf.length) return;
    let n = nodeOf.length;
    while (n <= id) n *= 2;
    const a = new Int32Array(n).fill(-1);
    a.set(nodeOf);
    nodeOf = a;
    const d = new Uint16Array(n);
    d.set(depthOf);
    depthOf = d;
  };

  let lastDir = startId;
  const parseBlock = (b: Uint8Array, start: number, end: number, dirId: number, first: number) => {
    const parent = nodeOf[dirId];
    if (parent == null || parent < 0) return;
    lastDir = parent;
    const depth = depthOf[dirId];
    const pctx = tree.ctx[parent];
    const pname = tree.names[parent].toLowerCase();
    const atRoot = depth === 0;
    let sub = 0;
    let o = start;
    while (o + 68 <= end) {
      const next = u32(b, o);
      const attrs = u32(b, o + 56);
      const nameLen = u32(b, o + 60);
      if (!nameLen || nameLen % 2 || o + 68 + nameLen > end || (next && (next < 68 + nameLen || o + next > end))) {
        tree.flags[parent] |= F_ERR;
        stats.errors++;
        return;
      }
      const tag = u32(b, o + 64);
      const name = fileName(b, o + 68, nameLen);
      const link = (attrs & 0x400) !== 0 && (tag & 0x20000000) !== 0;
      const fl = (attrs & 2 ? F_HIDDEN : 0) | (attrs & 4 ? F_SYSTEM : 0) | (link ? F_LINK : 0);
      if (attrs & 0x10) {
        if (name !== '.' && name !== '..') {
          const hid = first + sub++;
          const id = tree.add(parent, name, F_DIR | fl);
          tree.ctime[id] = ft(b, o + 8);
          tree.atime[id] = ft(b, o + 16);
          tree.mtime[id] = ft(b, o + 24);
          ensure(hid);
          if (link) {
            tree.cat[id] = Cat.other;
          } else {
            const cctx = dirContext(pctx, name.toLowerCase(), depth + 1, pname);
            tree.ctx[id] = cctx;
            tree.cat[id] = cctx & 15 ? (cctx & 15) - 1 : Cat.other;
            nodeOf[hid] = id;
            depthOf[hid] = depth + 1;
            stats.dirs++;
          }
        }
      } else {
        const id = tree.add(parent, name, fl);
        tree.ctime[id] = ft(b, o + 8);
        tree.atime[id] = ft(b, o + 16);
        tree.mtime[id] = ft(b, o + 24);
        if (link) {
          tree.cat[id] = Cat.other;
        } else {
          const size = u64(b, o + 40);
          const alloc = u64(b, o + 48);
          tree.size[id] = size;
          tree.alloc[id] = alloc;
          const c = fileCategory(pctx, name.toLowerCase(), size, atRoot);
          tree.cat[id] = c;
          stats.files++;
          stats.bytes += alloc;
          stats.cats[c] += alloc;
        }
      }
      if (next === 0) break;
      o += next;
    }
  };

  let ended = false;
  const consume = (buf: Uint8Array) => {
    let o = 0;
    while (o + 12 <= buf.length) {
      const dirId = u32(buf, o);
      const first = u32(buf, o + 4);
      const len = u32(buf, o + 8);
      if (dirId === 0xffffffff) {
        ended = true;
        o += 12;
        break;
      }
      if (first === 0xffffffff) {
        const node = dirId < nodeOf.length ? nodeOf[dirId] : -1;
        if (node >= 0) tree.flags[node] |= F_ERR;
        stats.errors++;
        o += 12;
        continue;
      }
      if (o + 12 + len > buf.length) break;
      parseBlock(buf, o + 12, o + 12 + len, dirId, first);
      o += 12 + len;
    }
    return o;
  };
  return { consume, ended: () => ended, currentPath: () => tree.path(lastDir) };
}
