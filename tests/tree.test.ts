import assert from 'node:assert/strict';
import test from 'node:test';
import { F_DIR, F_LINK, Tree } from '../src/engine/tree';
import { Cat } from '../src/shared/types';

function file(t: Tree, parent: number, alloc: number, last: number, cat: number) {
  const id = t.add(parent, 'file', 0);
  t.size[id] = alloc / 2;
  t.alloc[id] = alloc;
  t.atime[id] = last;
  t.cat[id] = cat;
  return id;
}

test('batch removal preserves sibling order and recomputes shared ancestors', () => {
  const t = new Tree(16);
  const root = t.add(-1, 'root', F_DIR);
  t.root = root;
  const a = t.add(root, 'a', F_DIR);
  const b = t.add(root, 'b', F_DIR);
  t.alloc[a] = 2; // Directory index blocks also count towards disk usage.
  const tail = file(t, a, 40, 70, Cat.videos);
  const first = file(t, a, 4, 10, Cat.music);
  const middle = file(t, a, 10, 30, Cat.archives);
  const second = file(t, a, 4, 20, Cat.photos);
  const head = file(t, a, 6, 50, Cat.apps);
  const link = t.add(b, 'link', F_LINK);
  const keep = file(t, b, 12, 15, Cat.documents);
  const drop = file(t, b, 18, 60, Cat.games);
  t.aggregate();
  assert.equal(t.cat[root], Cat.videos);

  t.removeMany([middle, drop, head, tail]);
  assert.deepEqual(t.childIds(a), [second, first]);
  assert.deepEqual(t.childIds(b), [keep, link]);
  assert.deepEqual([t.aFiles[root], t.aDirs[root], t.aSize[root], t.aAlloc[root]], [3, 2, 10, 22]);
  assert.equal(t.cat[a], Cat.photos); // First child wins a tie.
  assert.equal(t.cat[root], Cat.documents);
  assert.equal(t.aLast[root], 20);
});

test('overlapping and repeated removals are idempotent in either order', () => {
  for (const childFirst of [true, false]) {
    const t = new Tree(8);
    const root = t.add(-1, 'root', F_DIR);
    t.root = root;
    const keep = file(t, root, 12, 40, Cat.documents);
    const dir = t.add(root, 'dir', F_DIR);
    const nested = t.add(dir, 'nested', F_DIR);
    const child = file(t, nested, 40, 80, Cat.music);
    const sibling = file(t, dir, 20, 30, Cat.games);
    t.aggregate();
    const ids = childFirst ? [child, nested, dir] : [dir, nested, child];
    t.removeMany([...ids, dir, root, -1, t.n]);
    t.removeMany(ids);
    assert.ok(t.alive(root));
    assert.deepEqual(t.childIds(root), [keep]);
    for (const id of [dir, nested, child, sibling]) assert.ok(!t.alive(id));
    assert.deepEqual([t.aFiles[root], t.aDirs[root], t.aSize[root], t.aAlloc[root]], [1, 0, 6, 12]);
    assert.equal(t.aLast[root], 40);
    assert.equal(t.cat[root], Cat.documents);
  }
});

test('empty directories fall back to their own timestamps and classification', () => {
  const t = new Tree(4);
  const root = t.add(-1, 'root', F_DIR);
  t.root = root;
  const dir = t.add(root, 'dir', F_DIR);
  t.ctime[dir] = 15;
  t.mtime[dir] = 10;
  t.ctx[dir] = Cat.caches + 1;
  const child = file(t, dir, 12, 100, Cat.photos);
  t.aggregate();
  t.remove(child);
  assert.equal(t.aLast[root], 15);
  assert.equal(t.cat[dir], Cat.caches);
  assert.equal(t.cat[root], Cat.other);
});

test('subtree aggregation stays within its boundary even with siblings and out-of-order IDs', () => {
  const t = new Tree(8);
  const child = file(t, -1, 8, 60, Cat.music);
  const root = t.add(-1, 'root', F_DIR);
  t.root = root;
  const sibling = file(t, root, 20, 30, Cat.apps);
  const dir = t.add(root, 'dir', F_DIR);
  t.link(child, dir);
  t.aggregate();
  t.alloc[sibling] = 200;
  t.alloc[child] = 80;
  t.aggregate(dir);
  assert.equal(t.aAlloc[dir], 80);
  assert.equal(t.aAlloc[sibling], 20);
  assert.equal(t.aAlloc[root], 28);
  t.refreshAncestors(dir);
  assert.equal(t.aAlloc[root], 100);
  assert.equal(t.cat[root], Cat.music);
  t.removeMany([child]);
  assert.equal(t.aAlloc[root], 20);
  assert.equal(t.cat[root], Cat.apps);
});

test('deep folder aggregation and deletion do not recurse', () => {
  const depth = 20_000;
  const t = new Tree(depth + 1);
  t.root = t.add(-1, 'root', F_DIR);
  let parent = t.root;
  for (let i = 0; i < depth; i++) parent = t.add(parent, 'dir', F_DIR);
  t.aggregate();
  assert.equal(t.aDirs[t.root], depth);
  t.remove(t.first[t.root]);
  assert.ok(!t.alive(parent));
  assert.equal(t.aDirs[t.root], 0);
});
