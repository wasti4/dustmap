// Turbo scanner: reads the NTFS Master File Table straight from the volume.
// One sequential read of the MFT gives every
// file's name, parent, sizes and timestamps without touching directories.
// Requires administrator rights (opening \\.\C: for raw reading).
import fs from 'node:fs';
import type { Tree } from './tree';
import { MftParser } from './mft-parser';
export { MftParser };

export class MftUnavailable extends Error {
  constructor(
    public reason: 'not-admin' | 'not-ntfs' | 'failed',
    message?: string,
  ) {
    super(message ?? reason);
  }
}

interface Run {
  vcn: number;
  lcn: number; // -1 = sparse
  len: number;
}

const FILE_MAGIC = 0x454c4946; // "FILE"
const CHUNK = 8 * 1024 * 1024;

const u64 = (b: Buffer, o: number) => b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 4294967296;
const u48 = (b: Buffer, o: number) => b.readUInt32LE(o) + b.readUInt16LE(o + 4) * 4294967296;

/** Applies the update-sequence fixups of a multi-sector record. */
function fixup(b: Buffer, o: number, recordSize: number): boolean {
  const usaOfs = b.readUInt16LE(o + 4);
  const usaCount = b.readUInt16LE(o + 6);
  if (usaCount < 2 || usaOfs + usaCount * 2 > recordSize) return false;
  const stride = recordSize / (usaCount - 1);
  if (!Number.isInteger(stride) || stride < 256) return false;
  const usn = b.readUInt16LE(o + usaOfs);
  for (let i = 1; i < usaCount; i++) {
    const p = o + i * stride - 2;
    if (b.readUInt16LE(p) !== usn) return false;
    b.writeUInt16LE(b.readUInt16LE(o + usaOfs + i * 2), p);
  }
  return true;
}

function parseRuns(b: Buffer, p: number, end: number, startVcn: number): Run[] {
  const runs: Run[] = [];
  let lcn = 0;
  let vcn = startVcn;
  while (p < end) {
    const h = b[p++];
    if (h === 0) break;
    const ls = h & 0x0f;
    const os = h >> 4;
    if (ls === 0 || ls > 8 || os > 8 || p + ls + os > end) break;
    let len = 0;
    for (let i = ls - 1; i >= 0; i--) len = len * 256 + b[p + i];
    p += ls;
    if (os === 0) {
      runs.push({ vcn, lcn: -1, len });
    } else {
      let off = 0;
      for (let i = os - 1; i >= 0; i--) off = off * 256 + b[p + i];
      if (b[p + os - 1] & 0x80) off -= 2 ** (8 * os);
      lcn += off;
      runs.push({ vcn, lcn, len });
    }
    p += os;
    vcn += len;
  }
  return runs;
}

function findAttr(b: Buffer, o: number, recordSize: number, type: number, unnamedOnly: boolean): number {
  let a = o + b.readUInt16LE(o + 20);
  const end = o + Math.min(b.readUInt32LE(o + 24), recordSize);
  while (a + 16 <= end) {
    const t = b.readUInt32LE(a);
    if (t === 0xffffffff) break;
    const len = b.readUInt32LE(a + 4);
    if (len < 16 || a + len > end) break;
    if (t === type && (!unnamedOnly || b[a + 9] === 0)) return a;
    a += len;
  }
  return -1;
}

export interface MftResult {
  rootId: number;
  records: number;
}

export async function readMft(
  volume: string,
  tree: Tree,
  rootName: string,
  onProgress: (read: number, total: number, records: number) => void,
  isCancelled: () => boolean,
): Promise<MftResult> {
  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open('\\\\.\\' + volume.slice(0, 2), 'r');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new MftUnavailable(code === 'EPERM' || code === 'EACCES' ? 'not-admin' : 'failed', (e as Error).message);
  }
  try {
    const boot = Buffer.alloc(4096);
    await fh.read(boot, 0, 4096, 0);
    if (boot.toString('latin1', 3, 11) !== 'NTFS    ') throw new MftUnavailable('not-ntfs');
    const bytesPerSector = boot.readUInt16LE(0x0b);
    const spcRaw = boot[0x0d];
    const sectorsPerCluster = spcRaw <= 0x80 ? spcRaw : 2 ** (256 - spcRaw);
    const clusterSize = bytesPerSector * sectorsPerCluster;
    const mftLcn = u64(boot, 0x30);
    const cpr = boot.readInt8(0x40);
    const recordSize = cpr > 0 ? cpr * clusterSize : 2 ** -cpr;
    if (!clusterSize || recordSize < 256 || recordSize > 65536 || bytesPerSector < 256) {
      throw new MftUnavailable('failed', 'unexpected boot sector geometry');
    }
    const align = Math.max(512, bytesPerSector);

    const readAt = async (offset: number, length: number): Promise<Buffer> => {
      const start = Math.floor(offset / align) * align;
      const end = Math.ceil((offset + length) / align) * align;
      const buf = Buffer.alloc(end - start);
      await fh.read(buf, 0, buf.length, start);
      return Buffer.from(buf.subarray(offset - start, offset - start + length));
    };

    // --- $MFT's own record tells where the table lives on disk. ---
    const rec0 = await readAt(mftLcn * clusterSize, recordSize);
    if (rec0.readUInt32LE(0) !== FILE_MAGIC || !fixup(rec0, 0, recordSize)) throw new MftUnavailable('failed', 'bad $MFT record');
    const da = findAttr(rec0, 0, recordSize, 0x80, true);
    if (da < 0 || !rec0[da + 8]) throw new MftUnavailable('failed', 'no $MFT data attribute');
    const mftBytes = u64(rec0, da + 48);
    const mftAllocClusters = Math.ceil(u64(rec0, da + 40) / clusterSize);
    const runs = parseRuns(rec0, da + rec0.readUInt16LE(da + 32), da + rec0.readUInt32LE(da + 4), u64(rec0, da + 16));
    const lastVcn = u64(rec0, da + 24);

    const vcnToOffset = (vcn: number): number => {
      for (const r of runs) if (vcn >= r.vcn && vcn < r.vcn + r.len && r.lcn >= 0) return (r.lcn + (vcn - r.vcn)) * clusterSize;
      return -1;
    };

    if (lastVcn + 1 < mftAllocClusters) {
      // Heavily fragmented MFT: the rest of its run list lives in extension records.
      const al = findAttr(rec0, 0, recordSize, 0x20, false);
      if (al >= 0) {
        let list: Buffer;
        if (!rec0[al + 8]) {
          const vo = al + rec0.readUInt16LE(al + 20);
          list = rec0.subarray(vo, vo + rec0.readUInt32LE(al + 16));
        } else {
          const lr = parseRuns(rec0, al + rec0.readUInt16LE(al + 32), al + rec0.readUInt32LE(al + 4), 0);
          const size = u64(rec0, al + 48);
          list = Buffer.alloc(size);
          let pos = 0;
          for (const r of lr) {
            if (r.lcn < 0 || pos >= size) continue;
            const chunk = await readAt(r.lcn * clusterSize, r.len * clusterSize);
            chunk.copy(list, pos, 0, Math.min(chunk.length, size - pos));
            pos += chunk.length;
          }
        }
        const seen = new Set<number>();
        for (let p = 0; p + 26 <= list.length; ) {
          const t = list.readUInt32LE(p);
          const rl = list.readUInt16LE(p + 4);
          if (rl < 26) break;
          const ref = u48(list, p + 16);
          if (t === 0x80 && list[p + 6] === 0 && ref !== 0 && !seen.has(ref)) {
            seen.add(ref);
            const byteOff = ref * recordSize;
            const base = vcnToOffset(Math.floor(byteOff / clusterSize));
            if (base >= 0) {
              const rb = await readAt(base + (byteOff % clusterSize), recordSize);
              if (rb.readUInt32LE(0) === FILE_MAGIC && fixup(rb, 0, recordSize)) {
                const xa = findAttr(rb, 0, recordSize, 0x80, true);
                if (xa >= 0 && rb[xa + 8]) runs.push(...parseRuns(rb, xa + rb.readUInt16LE(xa + 32), xa + rb.readUInt32LE(xa + 4), u64(rb, xa + 16)));
              }
            }
          }
          p += rl;
        }
        runs.sort((a, b) => a.vcn - b.vcn);
      }
    }

    // --- Read the whole table sequentially, double-buffered. ---
    const total = Math.floor(mftBytes / recordSize);
    if (total < 16) throw new MftUnavailable('failed', 'MFT too small');
    const parser = new MftParser(tree, total, recordSize);

    const reads: { pos: number; len: number }[] = [];
    let planned = 0;
    for (const r of runs) {
      const bytes = r.len * clusterSize;
      for (let off = 0; off < bytes && planned < mftBytes; ) {
        const len = Math.min(CHUNK, bytes - off);
        reads.push({ pos: r.lcn < 0 ? -1 : r.lcn * clusterSize + off, len });
        off += len;
        planned += len;
      }
    }
    const doRead = async (i: number): Promise<Buffer> => {
      const rd = reads[i];
      const b = Buffer.allocUnsafeSlow(rd.len);
      if (rd.pos < 0) b.fill(0);
      else await fh.read(b, 0, rd.len, rd.pos);
      return b;
    };

    let rec = 0;
    let readBytes = 0;
    let carry: Buffer | null = null;
    let pending: Promise<Buffer> | null = reads.length ? doRead(0) : null;
    for (let i = 0; i < reads.length && rec < total; i++) {
      const chunk: Buffer = await pending!;
      pending = i + 1 < reads.length ? doRead(i + 1) : null;
      const data: Buffer = carry && carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const n = Math.min(Math.floor(data.length / recordSize), total - rec);
      parser.parseChunk(data, rec, n);
      rec += n;
      carry = data.length > n * recordSize ? Buffer.from(data.subarray(n * recordSize)) : null;
      readBytes += chunk.length;
      onProgress(Math.min(readBytes, mftBytes), mftBytes, rec);
      if (isCancelled()) {
        if (pending) await pending.catch(() => undefined);
        throw new Error('cancelled');
      }
    }
    return { rootId: parser.link(rootName), records: total };
  } finally {
    await fh.close().catch(() => undefined);
  }
}
