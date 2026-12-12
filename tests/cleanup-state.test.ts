import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { EngineEvent, NodeInfo, ScanSummary } from '../src/shared/types';

// The OS bridge is the only external boundary. Exercise the same store as the dialogs.
test('moving to trash keeps free space unchanged, reports progress and releases the UI on error', async () => {
  let processed = 0;
  const scans: string[] = [];
  let onEvent: (ev: EngineEvent) => void;
  const folder = { id: 7, dir: true, alloc: 200, files: 99, dirs: 1, path: 'X:\\sample' } as NodeInfo;
  const before = { root: 'X:\\', free: 100, total: 300, alloc: 200, cats: [], ms: 2420 } as unknown as ScanSummary;
  const mq = { matches: false, addEventListener() {} };
  Object.assign(globalThis, {
    document: { documentElement: { dataset: {} } },
    location: { search: '?lang=en' },
    window: { matchMedia: () => mq, addEventListener() {}, storage: {
      startup: async () => ({}), drives: async () => [], setChrome() {},
      onEngineEvent: (fn: typeof onEvent) => { onEvent = fn; },
      trash: async () => {
        onEvent({ type: 'cleanup', data: { processed: 1 } });
        processed = state.getState().cleanup?.processed ?? 0;
        return { ok: [folder.path], failed: [] };
      },
      space: async () => ({ total: 300, free: 100 }),
      remove: async (_paths: string[], mode: string) => {
        if (mode !== 'contents') throw new Error('OS error');
        onEvent({ type: 'cleanup', data: { processed: 63 } });
        return { ok: [folder.path], failed: [{ path: 'X:\\busy', error: 'in-use' }] };
      },
      engine: async (method: string, params: { root: string }) => {
        if (method === 'scan') { scans.push(params.root); return { scanId: 8 }; }
        if (method === 'refresh') return before;
        if (method === 'removed') return { ...before, alloc: 0 };
        if (method === 'insights') return [];
        throw new Error('unexpected method');
      },
    } },
  });
  const state = await import('../src/renderer/state');
  await state.init();
  state.setState({ summary: before });
  const pending = state.removeItems([folder], 'trash');
  const started = state.getState().cleanup;
  await pending;
  assert.equal(state.getState().freed, null);
  assert.equal(started?.total, 1);
  assert.equal(processed, 1);
  const end = state.getState().dialog;
  assert.ok(end?.type === 'cleanupEnd');
  assert.equal(end.job.result?.kind, 'success');
  assert.equal(end.job.processed, 1);
  assert.equal(state.getState().cleanup, null);
  assert.equal(state.getState().toasts.at(-1)?.kind, 'success');
  const failing = state.removeItems([folder], 'permanent');
  assert.equal(state.getState().cleanup?.total, 101);
  await failing;
  assert.equal(state.getState().cleanup, null);
  assert.equal(state.getState().toasts.at(-1)?.kind, 'error');
  const failed = state.getState().dialog;
  assert.ok(failed?.type === 'cleanupEnd');
  assert.equal(failed.job.result?.kind, 'error');
  assert.equal(failed.job.processed, 0);

  const other = { ...folder, path: 'X:\\busy', id: 8 };
  await state.removeItems([folder, other], 'contents');
  const partial = state.getState().dialog;
  assert.ok(partial?.type === 'cleanupEnd');
  assert.equal(partial.job.result?.kind, 'partial');
  assert.equal(partial.job.result?.skipped, 1);
  assert.equal(partial.job.processed, 63);
  assert.equal(partial.job.total, 200);

  // APFS must reindex even after a move to Trash: another hard link can take over its blocks.
  state.setState({
    startup: { platform: 'darwin', elevated: false, home: '/Users/test', systemDrive: '/', version: 'test' },
    summary: { ...before, root: '/Volumes/Test' },
  });
  await state.removeItems([{ ...folder, path: '/Volumes/Test/sample' }], 'trash');
  assert.deepEqual(scans, ['/Volumes/Test']);
  assert.equal(state.getState().freed, null);
  assert.equal(state.getState().toasts.at(-1)?.text, 'Moved to Trash');
  assert.equal(state.getState().cleanup, null);
  assert.equal(state.getState().dialog?.type, 'cleanupEnd');
});
