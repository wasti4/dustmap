// Engine host. Runs inside an Electron utility process (its own OS process,
// with a large libuv thread pool) and answers requests from the main process.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { readQueries } from './queries';
import type { ScanRequest, ScanSummary } from '../shared/types';
import { runScan, volumeSpace, walkSubtree, type ScanState } from './scanner';
import * as Q from './query';
import os from 'node:os';
import path from 'node:path';
import type { Tree } from './tree';
import { maskName, redactPath } from '../shared/redact';

// Demo-video recordings (dev only) mask personal names; see src/shared/redact.ts.
const REDACT = process.env.DUSTMAP_REDACT === '1';
const USER = path.basename(os.homedir()).toLowerCase();

/** Renames personal nodes in place, after classification has used the real names. */
function redactTree(tree: Tree) {
  const depth = new Int32Array(tree.n).fill(-1);
  const top = new Int32Array(tree.n).fill(-1);
  depth[tree.root] = 0;
  const stack: number[] = [];
  for (let id = 0; id < tree.n; id++) {
    if (!tree.alive(id) || depth[id] >= 0) continue;
    let p = id;
    while (p >= 0 && depth[p] < 0) {
      stack.push(p);
      p = tree.parent[p];
    }
    if (p < 0) {
      stack.length = 0;
      continue;
    }
    while (stack.length) {
      const c = stack.pop()!;
      depth[c] = depth[p] + 1;
      top[c] = depth[c] === 1 ? c : top[p];
      p = c;
    }
  }
  const names = tree.names.slice();
  for (let id = 0; id < tree.n; id++) {
    if (depth[id] <= 0 || names[id] == null) continue;
    tree.names[id] = maskName(names[id], depth[id], (names[top[id]] ?? '').toLowerCase(), USER);
  }
}

interface Port {
  on(ev: 'message', cb: (e: { data: { id: number; method: string; params: unknown } }) => void): void;
  postMessage(m: unknown): void;
}
const port = (process as unknown as { parentPort?: Port }).parentPort;

let scan: ScanState | null = null;
let ctl: { cancelled: boolean } | null = null;
let seq = 0;
let accessTracking: ScanSummary['accessTracking'] = 'unknown';

if (process.platform === 'win32') execFile(
  'reg',
  ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'NtfsDisableLastAccessUpdate'],
  { windowsHide: true, timeout: 5000 },
  (err, out) => {
    const m = /0x([0-9a-f]+)/i.exec(out ?? '');
    if (!err && m) accessTracking = parseInt(m[1], 16) & 1 ? 'off' : 'on';
  },
);

const post = (m: unknown) => port?.postMessage(m);

function need(): ScanState {
  if (!scan) throw new Error('no scan');
  return scan;
}

async function sum(s: ScanState): Promise<ScanSummary> {
  const sp = await volumeSpace(s.root);
  if (sp.total) s.free = sp.free;
  return Q.summary(s, accessTracking);
}

/** Re-reads one node from disk (after a cleanup) and patches the tree. */
async function refreshNode(s: ScanState, id: number) {
  const t = s.tree;
  if (!t.alive(id)) return;
  const p = t.path(id);
  let st: fs.Stats;
  try {
    st = await fs.promises.lstat(p);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') t.remove(id);
    return;
  }
  // A directory may have been replaced since it was scanned. Never re-walk a junction.
  if (st.isSymbolicLink() || st.isDirectory() !== t.isDir(id)) return;
  if (!t.isDir(id)) {
    t.size[id] = st.size;
    t.alloc[id] = st.blocks * 512 || 0;
    t.aSize[id] = t.size[id];
    t.aAlloc[id] = t.alloc[id];
  } else {
    for (let c = t.first[id]; c !== -1; c = t.next[c]) t.markDeleted(c);
    t.first[id] = -1;
    await walkSubtree(t, id, p, s.baseDepth + t.depthOf(id));
    t.aggregate(id);
  }
  t.refreshAncestors(id);
}

const handlers: Record<string, (p: never) => unknown> = {
  scan(p: ScanRequest) {
    const id = ++seq;
    if (ctl) ctl.cancelled = true;
    const c = { cancelled: false };
    ctl = c;
    runScan(id, p, (data) => post({ type: 'progress', data: REDACT ? { ...data, path: redactPath(data.path, USER) } : data }), c)
      .then((st) => {
        if (c.cancelled) return;
        if (REDACT) redactTree(st.tree);
        // Give memory back: trim array capacity, drop the previous scan, collect garbage.
        st.tree.compact();
        scan = null;
        (globalThis as { gc?: () => void }).gc?.();
        scan = st;
        if (ctl === c) ctl = null;
        post({ type: 'done', data: Q.summary(st, accessTracking) });
      })
      .catch((e: unknown) => {
        if (ctl === c) ctl = null;
        post({ type: 'error', data: { scanId: id, message: c.cancelled ? 'cancelled' : String((e as Error)?.message ?? e) } });
      });
    return { scanId: id };
  },
  cancel() {
    if (ctl) ctl.cancelled = true;
    return true;
  },
  summary: () => sum(need()),
  ...readQueries(need),
  async removed(p: { ids: number[] }) {
    const s = need();
    s.tree.removeMany(p.ids);
    s.insights = null;
    return sum(s);
  },
  async refresh(p: { ids: number[] }) {
    const s = need();
    for (const id of p.ids) await refreshNode(s, id);
    s.insights = null;
    return sum(s);
  },
  ping: () => 'pong',
};

port?.on('message', async (e) => {
  const { id, method, params } = e.data;
  try {
    const fn = handlers[method];
    if (!fn) throw new Error('unknown method ' + method);
    const result = await fn(params as never);
    post({ id, result });
  } catch (err) {
    post({ id, error: String((err as Error)?.message ?? err) });
  }
});
