import { Tree, F_DIR, F_USED, F_HIDDEN, F_SYSTEM } from './tree';
import { fileName } from './records';

const ROOT_RECORD = 5;
const BADCLUS_RECORD = 8;
const FILE_MAGIC = 0x454c4946; // "FILE"
const EPOCH_DIFF = 11644473600; // seconds between 1601-01-01 and 1970-01-01

/**
 * FILETIME (100 ns ticks since 1601, as hi:lo u32) to whole Unix seconds.
 * hi * 2^32 = hi * (429 * 1e7 + 4967296), so the division stays in exact
 * integers; a plain float sum can land on x.9999999 and lose a second.
 */
function filetimeSec(hi: number, lo: number): number {
  const s = hi * 429 + Math.floor((hi * 4967296 + lo) / 1e7) - EPOCH_DIFF;
  return s > 0 && s < 4294967295 ? s : 0;
}

const r16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const r32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const r64 = (b: Uint8Array, o: number) => r32(b, o) + r32(b, o + 4) * 4294967296;
const rft = (b: Uint8Array, o: number) => filetimeSec(r32(b, o + 4), r32(b, o));

/**
 * Parses FILE records into a Tree whose node ids are MFT record numbers.
 * Kept separate from the I/O so it can be unit-tested and benchmarked with a
 * synthetic table (see mft-selftest.ts) without administrator rights.
 */
export class MftParser {
  readonly parentRef: Uint32Array;
  readonly nameRank: Uint8Array;

  constructor(
    readonly tree: Tree,
    readonly total: number,
    readonly recordSize: number,
  ) {
    tree.resize(total + 4096);
    tree.n = total;
    tree.names = new Array<string>(total);
    this.parentRef = new Uint32Array(total);
    this.nameRank = new Uint8Array(total);
  }

  parseChunk(b: Uint8Array, firstRec: number, count: number) {
    const rs = this.recordSize;
    for (let k = 0; k < count; k++) this.parseRecord(b, k * rs, firstRec + k);
  }

  parseRecord(b: Uint8Array, o: number, rec: number) {
    if (r32(b, o) !== FILE_MAGIC) return;
    const hdrFlags = r16(b, o + 22);
    if (!(hdrFlags & 1)) return;
    const rs = this.recordSize;
    // Update sequence fixups (inlined: this is the hot path).
    const usaOfs = r16(b, o + 4);
    const usaCount = r16(b, o + 6);
    if (usaCount < 2 || usaOfs + usaCount * 2 > rs) return;
    const stride = rs / (usaCount - 1);
    const usn0 = b[o + usaOfs];
    const usn1 = b[o + usaOfs + 1];
    for (let i = 1; i < usaCount; i++) {
      const p = o + i * stride - 2;
      if (b[p] !== usn0 || b[p + 1] !== usn1) return;
      b[p] = b[o + usaOfs + i * 2];
      b[p + 1] = b[o + usaOfs + i * 2 + 1];
    }
    const baseRef = r32(b, o + 32) + r16(b, o + 36) * 4294967296;
    const target = baseRef !== 0 ? baseRef : rec;
    if (target >= this.total) return;
    const { flags, size, alloc, mtime, atime, ctime, names } = this.tree;
    if (baseRef === 0) flags[target] |= F_USED | (hdrFlags & 2 ? F_DIR : 0);
    let a = o + r16(b, o + 20);
    const used = r32(b, o + 24);
    const end = o + (used < rs ? used : rs);
    while (a + 16 <= end) {
      const type = r32(b, a);
      if (type === 0xffffffff) break;
      const len = r32(b, a + 4);
      if (len < 16 || a + len > end) break;
      const nonRes = b[a + 8];
      if (type === 0x30) {
        if (!nonRes) {
          const v = a + r16(b, a + 20);
          if (v + 66 > a + len || v + 66 + b[v + 64] * 2 > a + len) return;
          const ns = b[v + 65];
          const rank = ns === 2 ? 1 : ns === 0 ? 2 : 3; // prefer Win32 names over POSIX over DOS 8.3
          if (rank > this.nameRank[target]) {
            this.nameRank[target] = rank;
            names[target] = fileName(b, v + 66, b[v + 64] * 2);
            this.parentRef[target] = r32(b, v); // low 32 bits of the 48-bit record number
          }
        }
      } else if (type === 0x10) {
        if (!nonRes) {
          const v = a + r16(b, a + 20);
          ctime[target] = rft(b, v);
          mtime[target] = rft(b, v + 8);
          atime[target] = rft(b, v + 24);
          const fa = b[v + 32];
          if (fa & 2) flags[target] |= F_HIDDEN;
          if (fa & 4) flags[target] |= F_SYSTEM;
        }
      } else if (type === 0x80) {
        if (nonRes) {
          if (r32(b, a + 16) === 0 && r32(b, a + 20) === 0) {
            const attrFlags = r16(b, a + 12);
            let onDisk = r64(b, a + 40);
            if (attrFlags & 0x8001 && r16(b, a + 32) >= 72) onDisk = r64(b, a + 64); // compressed / sparse
            if (b[a + 9] === 0) size[target] += r64(b, a + 48);
            if (target !== BADCLUS_RECORD) alloc[target] += onDisk;
          }
        } else if (b[a + 9] === 0) {
          size[target] += r32(b, a + 16);
        }
      } else if (type === 0xa0 && nonRes && r32(b, a + 16) === 0 && r32(b, a + 20) === 0) {
        alloc[target] += r64(b, a + 40); // directory index blocks
      }
      a += len;
    }
  }

  /** Links named, in-use records to their parents. Returns the root id. */
  link(rootName: string): number {
    const tree = this.tree;
    const { flags, names } = tree;
    tree.root = ROOT_RECORD;
    names[ROOT_RECORD] = rootName;
    flags[ROOT_RECORD] |= F_USED | F_DIR;
    tree.parent[ROOT_RECORD] = -1;
    for (let r = 0; r < this.total; r++) {
      if (r === ROOT_RECORD || !(flags[r] & F_USED)) continue;
      const p = this.parentRef[r];
      if (!this.nameRank[r] || p >= this.total || p === r || !(flags[p] & F_USED) || !(flags[p] & F_DIR)) {
        flags[r] = 0;
        continue;
      }
      tree.link(r, p);
    }
    return ROOT_RECORD;
  }
}
