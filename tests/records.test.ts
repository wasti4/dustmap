import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tree, F_DIR } from '../src/engine/tree';
import { walkDecoder } from '../src/engine/records';
import { newWalkStats } from '../src/engine/scan-shared';

function packet(name: string, dirId: number, directory: boolean) {
  const bytes = Buffer.from(name, 'utf16le');
  const block = Buffer.alloc(12 + 68 + bytes.length);
  block.writeUInt32LE(dirId, 0);
  block.writeUInt32LE(1, 4);
  block.writeUInt32LE(68 + bytes.length, 8);
  block.writeUInt32LE(directory ? 0x10 : 0, 12 + 56);
  block.writeUInt32LE(bytes.length, 12 + 60);
  bytes.copy(block, 12 + 68);
  return block;
}

test('both Windows hosts decode the same nested NTFS names and split packets', () => {
  const name = 'тест-你好-📁-\ud800.txt';
  const end = Buffer.alloc(12);
  end.writeUInt32LE(0xffffffff);
  const input = Buffer.concat([packet('child', 0, true), packet(name, 1, false), end]);
  for (const data of [input, Uint8Array.from(input)]) {
    const t = new Tree(4);
    t.root = t.add(-1, 'D:\\', F_DIR);
    const stats = newWalkStats();
    const decoder = walkDecoder(t, 0, 0, stats);
    assert.equal(decoder.consume(data.subarray(0, 45)), 0);
    assert.equal(decoder.consume(data), input.length);
    assert.ok(decoder.ended());
    assert.equal(t.path(2), 'D:\\child\\' + name);
    assert.equal(stats.files, 1);
    assert.equal(stats.dirs, 1);
  }
});

test('invalid record lengths cannot read a name from the next directory block', () => {
  const tree = new Tree(4);
  tree.root = tree.add(-1, 'D:\\', F_DIR);
  const decoder = walkDecoder(tree, 0, 0, newWalkStats());
  const invalid = packet('abc', 0, false);
  invalid.writeUInt32LE(40, 12 + 60);
  const data = Buffer.concat([invalid, packet('second', 0, false)]);
  assert.equal(decoder.consume(data), data.length);
  assert.equal(tree.n, 2);
  assert.equal(tree.names[1], 'second');
  assert.ok(!decoder.ended());
});
