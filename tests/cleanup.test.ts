import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, readdir, mkdir, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanupPaths } from '../src/main/cleanup';
import { estimateRemaining, freedSpace } from '../src/renderer/lib/cleanup';

// Windows runners may expose TEMP via an 8.3 alias. Give the simulated
// profile its canonical root, leaving links created inside it intact.
async function testDirectory() {
  return realpath(await mkdtemp(join(tmpdir(), 'dustmap-test-')));
}

test('time estimate waits for measurable work and goes away after completion or a stall', () => {
  assert.equal(estimateRemaining(0, 100, 2000, 0), null);
  assert.equal(estimateRemaining(1, 10, 100, 0), null);
  assert.equal(estimateRemaining(25, 100, 2000, 100), 6000);
  assert.equal(estimateRemaining(25, 100, 14000, 12000), null);
  assert.equal(estimateRemaining(100, 100, 9000, 0), null);
  assert.equal(estimateRemaining(101, 100, 9000, 0), null);
});

test('never reports trash transfers, missing disk readings or unrelated growth as freed space', () => {
  assert.equal(freedSpace('trash', 400, 500, 100), 0);
  assert.equal(freedSpace('contents', 400, 400, 100), 0);
  assert.equal(freedSpace('permanent', null, 500, 100), 0);
  assert.equal(freedSpace('permanent', 400, 460, 100), 60);
  assert.equal(freedSpace('contents', 400, 800, 100), 100);
  assert.equal(freedSpace('permanent', 400, 380, 100), 0);
});

test('cleanup counts files and folders in one selected tree and refuses an unrelated contents path', async () => {
  const dir = await testDirectory();
  const child = join(dir, 'nested');
  await mkdir(child);
  await writeFile(join(child, 'a.txt'), 'a');
  await writeFile(join(dir, 'b.txt'), 'b');
  const protectedResult = await cleanupPaths([dir], 'contents', () => {});
  assert.equal(protectedResult.failed.length, 1);
  assert.equal(await readFile(join(child, 'a.txt'), 'utf8'), 'a');
  const steps: number[] = [];
  const result = await cleanupPaths([child], 'permanent', n => steps.push(n));
  assert.deepEqual(result.ok, [child]);
  assert.deepEqual(steps, [1, 2]);
  assert.deepEqual(await readdir(dir), ['b.txt']);
  await cleanupPaths([dir], 'permanent', () => {});
});

test('cache cleanup preserves its root, reports progress, and does not follow directory links', { skip: process.platform !== 'win32' }, async () => {
  const dir = await testDirectory();
  const cache = join(dir, 'pip', 'Cache');
  const keep = join(dir, 'data');
  await mkdir(cache, { recursive: true });
  await mkdir(keep);
  await writeFile(join(keep, 'file.txt'), 'safe');
  await symlink(keep, join(cache, 'junction'), 'junction');
  await writeFile(join(cache, 'cached'), 'cache');
  const steps: number[] = [];
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  try {
    const result = await cleanupPaths([cache], 'contents', n => steps.push(n));
    assert.deepEqual(result.ok, [cache]);
    assert.equal(steps.at(-1), 2);
    assert.deepEqual(await readdir(cache), []);
    assert.equal(await readFile(join(keep, 'file.txt'), 'utf8'), 'safe');
  } finally {
    if (previous == null) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await cleanupPaths([dir], 'permanent', () => {});
  }
});

test('trash reports protected and failed items as processed and continues after failure', { skip: process.platform !== 'win32' }, async () => {
  const paths = ['C:\\', 'D:\\sample\\locked', 'D:\\sample\\ok'];
  const steps: number[] = [];
  const result = await cleanupPaths(paths, 'trash', n => steps.push(n), async p => {
    if (p === paths[1]) throw new Error('locked');
  });
  assert.deepEqual(steps, [1, 2, 3]);
  assert.deepEqual(result.ok, [paths[2]]);
  assert.deepEqual(result.failed.map(f => f.path), paths.slice(0, 2));
});

test('a junction replacing the cache root is refused and parallel branches report each entry once', { skip: process.platform !== 'win32' }, async () => {
  const dir = await testDirectory();
  const data = join(dir, 'existing');
  const cache = join(dir, 'npm-cache');
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  try {
    await mkdir(data);
    await writeFile(join(data, 'keep'), 'untouched');
    await symlink(data, cache, 'junction');
    const result = await cleanupPaths([cache], 'contents', () => {});
    assert.equal(result.failed.length, 1);
    assert.equal(await readFile(join(data, 'keep'), 'utf8'), 'untouched');

    const branch = join(dir, 'work');
    await mkdir(branch);
    for (let i = 0; i < 5; i++) {
      const leaf = join(branch, String(i));
      await mkdir(leaf);
      await Promise.all(Array.from({ length: 18 }, (_, j) => writeFile(join(leaf, String(j)), 'x')));
    }
    const steps: number[] = [];
    const removed = await cleanupPaths([branch], 'permanent', n => steps.push(n));
    assert.deepEqual(removed.ok, [branch]);
    assert.deepEqual(steps, Array.from({ length: 96 }, (_, i) => i + 1));
    assert.equal(await readFile(join(data, 'keep'), 'utf8'), 'untouched');
  } finally {
    if (previous == null) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await cleanupPaths([dir], 'permanent', () => {});
  }
});
