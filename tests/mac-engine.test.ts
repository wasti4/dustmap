import test from 'node:test';
import assert from 'node:assert/strict';
import { contextForPath } from '../src/engine/classify';
import { macDecoder } from '../src/engine/mac-records';
import { newWalkStats } from '../src/engine/scan-shared';
import { readQueries } from '../src/engine/queries';
import type { ScanState } from '../src/engine/scanner';
import { Tree, F_DIR, F_ERR, F_LINK } from '../src/engine/tree';

const MB = 1024 * 1024;
const home = '/Users/alex';

function fixture(root: string, volume = '/') {
  const tree = new Tree(32, '/');
  tree.root = tree.add(-1, root, F_DIR);
  const { ctx, depth } = contextForPath(root, 'darwin', volume);
  tree.ctx[tree.root] = ctx;
  const stats = newWalkStats();
  const decoder = macDecoder(tree, tree.root, depth, stats);
  const feed = (...rows: unknown[][]) => rows.forEach((row) => decoder.consume(JSON.stringify(row)));
  const mac = {
    volume,
    trashPath: volume === '/' ? home + '/.Trash' : volume + '/.Trashes/501',
    cacheRoots: [home + '/Library/Caches', home + '/.cache'],
  };
  const scan = { root, tree, rootId: tree.root, baseDepth: depth, mac } as ScanState;
  return { tree, stats, decoder, feed, queries: readQueries(() => scan) };
}

test('macOS walker records preserve POSIX names and count allocated blocks once per hard-linked file', () => {
  const { tree, stats, decoder, feed, queries } = fixture('/');
  feed(
    [0, 0, 1, 'Фото\\2026', 0, 0, 0, 0, 0],
    [1, 1, 0, '春.bin', 2000, 4096, 10, 11, 12, '1:9007199254740993'],
    [1, 1, 0, 'copy', 2000, 4096, 10, 11, 12, '1:9007199254740993'],
    [1, 1, 2, 'link', 99, 100, 1, 2, 3],
    [1], ['done', 4],
  );
  tree.aggregate();
  assert.equal(decoder.ended(), true);
  assert.equal(decoder.currentPath(), '/Фото\\2026');
  assert.deepEqual(queries.paths({ ids: [2, 3] }), ['/Фото\\2026/春.bin', '/Фото\\2026/copy']);
  assert.ok(tree.flags[1] & F_ERR);
  assert.ok(tree.flags[4] & F_LINK);
  assert.deepEqual([stats.errors, stats.bulkEntries, stats.files, stats.dirs], [1, 4, 2, 1]);
  assert.deepEqual([tree.aSize[0], tree.aAlloc[0], stats.bytes], [4000, 4096, 4096]);
});

test('macOS insights respect the active profile and exact cache casing', () => {
  const { tree, feed, queries } = fixture(home + '/Library');
  feed(
    [0, 0, 1, 'Caches', 0, 0, 0, 0, 0],
    [1, 1, 0, 'a', 64 * MB, 64 * MB, 0, 0, 0],
    [0, 0, 1, 'caches', 0, 0, 0, 0, 0],
    [3, 1, 0, 'b', 50 * MB, 50 * MB, 0, 0, 0],
    [0, 0, 1, '.cache', 0, 0, 0, 0, 0],
    [5, 1, 0, 'c', 60 * MB, 60 * MB, 0, 0, 0],
    ['done', 6],
  );
  tree.aggregate();
  assert.deepEqual(queries.insightItems({ kind: 'caches' }).map((i) => i.path), [home + '/Library/Caches']);
});

test('macOS external volume recommends only the current UID’s Trash and excludes Windows system hints', () => {
  const root = '/Volumes/Archive';
  const { tree, feed, queries } = fixture(root, root);
  feed(
    [0, 0, 1, '.Trashes', 0, 0, 0, 0, 0],
    [1, 1, 1, '501', 0, 0, 0, 0, 0],
    [2, 2, 0, 'mine', 4 * MB, 4 * MB, 0, 0, 0],
    [1, 1, 1, '502', 0, 0, 0, 0, 0],
    [4, 2, 0, 'other', 9 * MB, 9 * MB, 0, 0, 0],
    [0, 0, 1, 'Windows.old', 0, 0, 0, 0, 0],
    [6, 1, 0, 'data', 60 * MB, 60 * MB, 0, 0, 0],
    [0, 0, 0, 'hiberfil.sys', 2048 * MB, 2048 * MB, 0, 0, 0],
    ['done', 8],
  );
  tree.aggregate();
  assert.deepEqual(queries.insights().map((i) => [i.kind, i.bytes]), [['trash', 4 * MB]]);
  assert.equal(queries.insightItems({ kind: 'trash' })[0].path, root + '/.Trashes/501');
});

test('invalid walker records cannot inject paths or mutate a completed index', () => {
  const { tree, decoder, feed } = fixture('/');
  assert.throws(() => feed([33, 0, 1, 'missing', 0, 0, 0, 0, 0]));
  for (const name of ['', '.', '..', 'sub/folder', 'foo\0bar']) {
    assert.throws(() => feed([0, 0, 1, name, 0, 0, 0, 0, 0]));
  }
  assert.equal(decoder.ended(), false);
  feed(['done', 0]);
  assert.throws(() => feed([0, 0, 1, 'late', 0, 0, 0, 0, 0]));
  assert.equal(tree.n, 1);
});
