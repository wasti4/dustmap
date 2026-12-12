// One worker owns the index. Navigation away or a new scan releases it in one step.
import { Tree, F_DIR } from '../engine/tree';
import { readQueries } from '../engine/queries';
import { walkDecoder } from '../engine/records';
import { MftParser } from '../engine/mft-parser';
import { classifyTree, newWalkStats } from '../engine/scan-shared';
import { contextForPath } from '../engine/classify';
import { summary } from '../engine/query';
import type { ScanState } from '../engine/scanner';
import type { ScanRequest, ScanSummary } from '../shared/types';

interface Meta {
  mode: 'walk' | 'mft';
  turboNote?: ScanState['turboNote'];
  total: number;
  recordSize: number;
}
type Space = { total: number; free: number };
let scan: ScanState;
let tracking: ScanSummary['accessTracking'];
let seq = 0;
const pending = new Map<number, { resolve: (value: never) => void; reject: (e: Error) => void }>();
let accept: ((block: Uint8Array, meta: Meta) => void) | undefined;
let parseError: unknown;

function native<T>(method: string, path: string, turbo = false): Promise<T> {
  return new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject });
    postMessage({ id: seq, native: { method, path, turbo } });
  });
}

async function read(root: string, turbo: boolean, subtree?: number) {
  const { ctx, depth } = contextForPath(root);
  const tree = scan.tree;
  const stats = newWalkStats();
  const start = subtree ?? tree.add(-1, root, F_DIR);
  tree.ctx[start] = ctx;
  const decoder = walkDecoder(tree, start, depth, stats);
  let parser: MftParser | undefined;
  let records = 0;
  let last = 0;
  const used = Math.max(1, scan.total - scan.free);
  parseError = null;
  accept = (block, meta) => {
    if (meta.mode === 'mft') {
      parser ??= new MftParser(tree, meta.total, meta.recordSize);
      const count = block.length / meta.recordSize;
      if (!Number.isInteger(count) || records + count > meta.total) throw new Error('bad-mft-block');
      parser.parseChunk(block, records, count);
      records += count;
    } else if (decoder.consume(block) !== block.length) throw new Error('bad-directory-block');
    const now = Date.now();
    if (subtree != null || now - last < 100) return;
    last = now;
    const fraction = parser ? records / meta.total : scan.isVolume ? Math.min(0.99, stats.bytes / used) : -1;
    postMessage({ type: 'progress', data: {
      scanId: scan.id, mode: meta.mode, phase: meta.mode, total: scan.total, free: scan.free, fraction,
      files: parser ? records : stats.files, dirs: stats.dirs, bytes: parser ? fraction * used : stats.bytes,
      path: parser ? root : decoder.currentPath(), cats: parser ? [] : Array.from(stats.cats),
    } });
  };
  let meta: Meta;
  try {
    meta = await native<Meta>('read', root, turbo);
  } finally {
    // Drop the parser's parent table and directory mapping as soon as the stream ends.
    accept = undefined;
  }
  if (parseError) throw parseError;
  if (subtree == null) {
    scan.mode = meta.mode;
    scan.turboNote = meta.turboNote ?? scan.turboNote;
    scan.errors = stats.errors;
  }
  if (meta.mode === 'mft') {
    if (!parser || records !== meta.total) throw new Error('incomplete-mft');
    scan.rootId = parser.link(root);
    classifyTree(tree, tree.root, ctx, depth);
  } else {
    if (!decoder.ended()) throw new Error('incomplete-walk');
    if (subtree == null) tree.root = scan.rootId = start;
  }
  tree.aggregate(subtree ?? tree.root);
}

async function run(id: number, { root, turbo }: ScanRequest) {
  const started = Date.now();
  const space = await native<Space>('space', root);
  const isVolume = /^[a-z]:\\$/i.test(root);
  const baseDepth = contextForPath(root).depth;
  scan = {
    ...space, id, root, isVolume, baseDepth, tree: new Tree(4096), rootId: -1,
    mode: 'walk', ms: 0, scannedAt: 0, errors: 0, insights: null,
    turboNote: turbo && !isVolume ? 'not-volume' : undefined,
  };
  try {
    await read(root, turbo && isVolume);
    if (scan.mode === 'mft' && scan.tree.aFiles[scan.rootId] <= 10) throw new Error('incomplete-mft');
  } catch (error) {
    if (!turbo || !isVolume) throw error;
    scan.tree = new Tree(4096);
    scan.turboNote = 'failed';
    await read(root, false);
  }
  scan.tree.compact();
  scan.scannedAt = Date.now();
  scan.ms = scan.scannedAt - started;
  postMessage({ type: 'done', data: summary(scan, tracking) });
}

async function refresh(id: number) {
  const t = scan.tree;
  if (!t.alive(id)) return;
  const path = t.path(id);
  const info = await native<{ kind: string; size: number; alloc: number }>('stat', path);
  if (info.kind === 'missing') return t.remove(id);
  if (info.kind === 'directory' && t.isDir(id)) {
    for (let c = t.first[id]; c !== -1; c = t.next[c]) t.markDeleted(c);
    t.first[id] = -1;
    await read(path, false, id);
  } else if (info.kind === 'file' && !t.isDir(id)) {
    t.size[id] = t.aSize[id] = info.size;
    t.alloc[id] = t.aAlloc[id] = info.alloc;
  } else return;
  t.refreshAncestors(id);
}

let queries: Record<string, (p: never) => unknown>;
onmessage = async ({ data }) => {
  if (data.block) {
    try {
      if (!parseError && accept) accept(new Uint8Array(data.block), data.meta);
    } catch (err) { parseError = err; }
    finally { postMessage({ ack: data.id }); }
  } else if (data.response) {
    const request = pending.get(data.response);
    pending.delete(data.response);
    if (data.error) request?.reject(new Error(data.error));
    else request?.resolve(data.result as never);
  } else if (data.scanId) {
    tracking = data.tracking;
    queries = readQueries(() => scan, data.env);
    try { await run(data.scanId, data.params); }
    catch { postMessage({ type: 'error', data: { scanId: data.scanId, message: 'scan-failed' } }); }
  } else {
    const { id, method, params } = data;
    try {
      let result;
      if (method === 'removed' || method === 'refresh' || method === 'summary') {
        if (method === 'removed') scan.tree.removeMany(params.ids);
        if (method === 'refresh') for (const key of params.ids) await refresh(key);
        scan.insights = null;
        scan.free = (await native<Space>('space', scan.root)).free;
        result = summary(scan, tracking);
      } else if (Object.hasOwn(queries, method)) result = queries[method](params as never);
      else throw new Error('unknown-method');
      postMessage({ id, result });
    } catch { postMessage({ id, error: 'query-failed' }); }
  }
};
