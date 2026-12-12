import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MacIndex } from '../src/lite/mac/index';
import { readQueries } from '../src/engine/queries';

const scope = {
  root: '/Volumes/Demo', volume: '/Volumes/Demo', trashPath: '/Volumes/Demo/.Trashes/502',
  cacheRoots: [], total: 16384, free: 12288, isVolume: true,
};

test('Lite for Mac streams UTF-8 across arbitrary packet boundaries and counts hard links once', () => {
  const index = new MacIndex(4, scope);
  const bytes = Buffer.from([
    [0, 0, 1, 'Мои файлы', 0, 0, 1, 2, 3],
    [1, 1, 0, '🌕.png', 83, 4096, 1, 2, 3, '7:18'],
    [0, 0, 0, 'copy.png', 83, 4096, 1, 2, 3, '7:18'],
    ['done', 3],
  ].map((row) => JSON.stringify(row)).join('\n') + '\n');
  for (const b of bytes) index.append(Uint8Array.of(b));
  const s = index.finish();
  assert.equal(s.scanId, 4);
  assert.equal(s.size, 166);
  assert.equal(s.alloc, 4096);
  assert.equal(s.files, 2);
  const q = readQueries(() => index.state);
  assert.deepEqual(q.paths({ ids: [2] }), ['/Volumes/Demo/Мои файлы/🌕.png']);
});

test('Lite for Mac refuses a missing end marker, truncated UTF-8 or data after completion', () => {
  for (const block of [Buffer.from('[0]\n'), Buffer.from([0xf0]), Buffer.from('["done",0]\n[0]\n')]) {
    const index = new MacIndex(1, scope);
    assert.throws(() => { index.append(block); index.finish(); });
  }
});
