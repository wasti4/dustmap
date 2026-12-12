import assert from 'node:assert/strict';
import test from 'node:test';
import { categoryTotals, children, detail, summary } from '../src/engine/query';
import type { ScanState } from '../src/engine/scanner';
import { F_DIR, F_LINK, Tree } from '../src/engine/tree';
import { Cat } from '../src/shared/types';

function scan() {
  const tree = new Tree(16);
  tree.root = tree.add(-1, 'root', F_DIR);
  const state = { tree, rootId: tree.root } as ScanState;
  return { tree, state, root: tree.root };
}

test('growing folder pages reuse one stable natural sort and report the remaining bytes', () => {
  const { tree, state, root } = scan();
  tree.alloc[root] = 4096;
  for (const [i, name] of ['file10', 'file2', 'FILE02', 'file100'].entries()) {
    const id = tree.add(root, name, 0);
    tree.alloc[id] = (i + 1) * 10;
    tree.size[id] = 4 - i;
  }
  tree.aggregate();
  let reads = 0;
  const childIds = tree.childIds.bind(tree);
  tree.childIds = (id) => {
    reads++;
    return childIds(id);
  };
  const query = { id: root, metric: 'alloc', sort: 'name' } as const;
  const first = children(state, { ...query, limit: 2 });
  assert.deepEqual(first.items.map((n) => n.name), ['FILE02', 'file2']);
  assert.equal(first.restValue, 50);
  first.items[0].name = 'changed';
  const longer = children(state, { ...query, limit: 3 });
  assert.deepEqual(longer.items.map((n) => n.name), ['FILE02', 'file2', 'file10']);
  assert.equal(longer.restValue, 40);
  assert.equal(children(state, { ...query, offset: 3, limit: 1 }).restValue, 0);
  assert.equal(children(state, { ...query, offset: 1, limit: 1 }).restValue, 50);
  assert.equal(reads, 1);
  assert.equal(children(state, { ...query, metric: 'size', limit: 2 }).restValue, 5);
  assert.equal(children(state, { ...query, desc: true }).items[0].name, 'file100');
  assert.equal(children(state, { ...query, sort: 'value', metric: 'size' }).items[0].name, 'file10');
});

test('file refresh and removals invalidate both order and category totals', () => {
  const { tree, state, root } = scan();
  const a = tree.add(root, 'a', 0);
  const b = tree.add(root, 'b', 0);
  tree.alloc[a] = 10;
  tree.alloc[b] = 20;
  tree.cat[a] = Cat.photos;
  tree.cat[b] = Cat.music;
  tree.aggregate();
  const query = { id: root, metric: 'alloc', limit: 1 } as const;
  assert.equal(children(state, query).items[0].id, b);
  const before = summary(state, 'unknown');
  before.cats[Cat.photos].alloc = 0;
  assert.equal(detail(state, root)?.catBreakdown[Cat.photos], 10);

  tree.alloc[a] = tree.aAlloc[a] = 30;
  tree.refreshAncestors(a);
  assert.equal(children(state, query).items[0].id, a);
  assert.equal(children(state, query).restValue, 20);
  assert.equal(detail(state, root)?.catBreakdown[Cat.photos], 30);
  tree.removeMany([a]);
  assert.equal(children(state, query).items[0].id, b);
  assert.equal(detail(state, root)?.catBreakdown[Cat.photos], 0);
  assert.equal(detail(state, a), null);
});

test('folder refresh drops stale children and categories even when totals stay unchanged', () => {
  const { tree, state, root } = scan();
  const folder = tree.add(root, 'folder', F_DIR);
  const old = tree.add(folder, 'old', 0);
  tree.alloc[old] = 512;
  tree.cat[old] = Cat.music;
  tree.aggregate();
  const query = { id: folder, metric: 'alloc' } as const;
  assert.equal(children(state, query).items[0].id, old);
  assert.equal(categoryTotals(tree, root)[Cat.music].alloc, 512);

  tree.markDeleted(old);
  tree.first[folder] = -1;
  assert.equal(children(state, query).total, 0);
  const fresh = tree.add(folder, 'new', 0);
  assert.equal(children(state, query).items[0].id, fresh);
  tree.alloc[fresh] = 512;
  tree.cat[fresh] = Cat.videos;
  tree.add(folder, 'link', F_LINK);
  tree.aggregate(folder);
  tree.refreshAncestors(folder);
  assert.equal(categoryTotals(tree, root)[Cat.music].alloc, 0);
  assert.equal(detail(state, folder)?.catBreakdown[Cat.videos], 512);
  tree.cat[fresh] = Cat.apps;
  tree.aggregate();
  assert.equal(detail(state, folder)?.catBreakdown[Cat.apps], 512);
});

test('category totals include directory allocation, skip links and stay in the selected subtree', () => {
  const { tree, state, root } = scan();
  const other = tree.add(root, 'other', 0);
  tree.alloc[other] = 256;
  tree.cat[other] = Cat.music;
  const folder = tree.add(root, 'folder', F_DIR);
  tree.alloc[folder] = 32;
  const nested = tree.add(folder, 'nested', F_DIR);
  const file = tree.add(nested, 'song', 0);
  tree.cat[file] = Cat.music;
  tree.size[file] = 100;
  tree.alloc[file] = 128;
  const link = tree.add(folder, 'link', F_LINK);
  tree.cat[link] = Cat.music;
  tree.alloc[link] = 64;
  tree.aggregate();
  assert.deepEqual(categoryTotals(tree, folder)[Cat.music], { alloc: 160, size: 100, count: 1 });
  assert.equal(detail(state, root)?.catBreakdown[Cat.music], 416);
  assert.equal(detail(state, folder)?.catBreakdown[Cat.music], 160);
});
