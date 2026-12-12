import assert from 'node:assert/strict';
import test from 'node:test';
import { contextForPath, ctxCat } from '../src/engine/classify';
import { computeInsights } from '../src/engine/query';
import { classifyTree, type ScanState } from '../src/engine/scanner';
import { F_DIR, F_LINK, Tree } from '../src/engine/tree';
import { cleanupKind } from '../src/shared/cache';
import { Cat } from '../src/shared/types';

const MB = 1024 * 1024;
const env = { LOCALAPPDATA: 'C:\\Users\\Alex\\AppData\\Local', APPDATA: 'C:\\Users\\Alex\\AppData\\Roaming', SystemRoot: 'C:\\Windows' };

function scan(root: string, entries: [string, number, number?][]) {
  const tree = new Tree(128);
  tree.root = tree.add(-1, root, F_DIR);
  for (const [path, mb, flags = 0] of entries) {
    let id = tree.root;
    for (const name of path.split('\\')) {
      id = tree.childIds(id).find((c) => tree.names[c] === name) ?? tree.add(id, name, F_DIR);
    }
    tree.flags[id] |= flags;
    tree.alloc[tree.add(id, 'data', 0)] = mb * MB;
  }
  const { ctx, depth } = contextForPath(root);
  classifyTree(tree, tree.root, ctx, depth);
  tree.aggregate();
  const state = { tree, rootId: tree.root, baseDepth: depth } as ScanState;
  return computeInsights(state, env).filter((i) => i.deleteMode === 'contents').map((i) => ({
    kind: i.kind, mb: i.bytes / MB, paths: i.ids.map((id) => tree.path(id)),
  }));
}

test('a large npm cache must not bring an installed pip package into the cleanup list', () => {
  const pip = 'Projects\\app\\.venv\\Lib\\site-packages\\pip';
  const result = scan('C:\\Users\\Alex', [
    [pip, 6],
    ['AppData\\Local\\npm-cache\\_cacache', 40],
  ]);
  assert.deepEqual(result, [{ kind: 'caches', mb: 40, paths: [env.LOCALAPPDATA + '\\npm-cache'] }]);
  assert.equal(ctxCat(contextForPath('C:\\Users\\Alex\\' + pip).ctx), Cat.developer);
});

test('recognizes known browser and application caches relative to the active profile', () => {
  for (const path of [
    'c:/users/ALEX/AppData/Local/Google/Chrome/User Data/Default/Cache/',
    env.LOCALAPPDATA + '\\Microsoft\\Edge\\User Data\\Profile 2\\Code Cache',
    env.LOCALAPPDATA + '\\Mozilla\\Firefox\\Profiles\\abcd1234.default-release\\cache2',
    env.APPDATA + '\\Code\\GPUCache',
    env.APPDATA + '\\npm-cache',
  ]) assert.equal(cleanupKind(path, env), 'caches', path);
  assert.equal(cleanupKind('C:\\Windows\\Temp', env), 'temp');
  assert.equal(cleanupKind('D:/relocated/pip/cache', { LOCALAPPDATA: 'D:\\Relocated\\' }), 'caches');
});

test('contents cleanup fails closed outside exact, recognized directories', () => {
  for (const path of [
    'pip\\Cache',
    'C:\\Windows\\Temp.old',
    'C:\\Windows\\Temp\\child',
    env.LOCALAPPDATA + '\\pip',
    env.LOCALAPPDATA + '\\Yarn',
    env.LOCALAPPDATA + '\\pip\\Cache\\..',
    env.LOCALAPPDATA + '\\pip\\Cache\\child',
    env.LOCALAPPDATA + '\\Google\\Chrome\\User Data\\Default\\Service Worker\\CacheStorage',
    env.LOCALAPPDATA + '\\Google\\Chrome\\User Data\\..\\Cache',
    env.LOCALAPPDATA + 'Backup\\npm-cache',
    env.APPDATA + '\\pip\\Cache',
  ]) assert.equal(cleanupKind(path, env), null, path);
  assert.equal(cleanupKind(env.LOCALAPPDATA + '\\npm-cache', {}), null);
});

test('only the actual cache below pip or Yarn is eligible, even when scanning Local directly', () => {
  const result = scan(env.LOCALAPPDATA, [
    ['pip\\Cache', 20],
    ['pip\\config', 40],
    ['Yarn\\Cache', 14],
    ['Yarn\\bin', 55],
    ['Temp', 63],
  ]);
  assert.deepEqual(result, [
    { kind: 'temp', mb: 63, paths: [env.LOCALAPPDATA + '\\Temp'] },
    { kind: 'caches', mb: 34, paths: [env.LOCALAPPDATA + '\\pip\\Cache', env.LOCALAPPDATA + '\\Yarn\\Cache'] },
  ]);
});

test('display categories, lookalikes and links cannot authorize clearing a directory', () => {
  assert.equal(ctxCat(contextForPath('C:\\work\\.cache').ctx), Cat.caches);
  assert.deepEqual(scan('C:\\', [
    ['work\\.cache', 50],
    ['work\\npm-cache', 50],
    ['work\\node_modules\\module\\cache', 50],
    ['work\\.venv\\Lib\\site-packages\\pip\\Cache', 50],
    ['Windows\\System32\\cache', 50],
    ['Users\\Other\\AppData\\Local\\npm-cache', 50],
    ['Users\\Alex\\AppData\\Local\\projects\\local\\Temp', 50],
    ['Users\\Alex\\AppData\\Local\\projects\\pip\\Cache', 50],
    ['Users\\Alex\\AppData\\Local\\npm-cache', 50, F_LINK],
  ]), []);
});

test('only explicit project cleanup rules may suggest permanent deletion', () => {
  for (const name of ['constructor', '__proto__', 'node_modules']) {
    const tree = new Tree(8);
    const rootId = tree.root = tree.add(-1, 'project', F_DIR);
    tree.mtime[tree.add(rootId, 'package.json', 0)] = 1;
    const folder = tree.add(rootId, name, F_DIR);
    tree.alloc[tree.add(folder, 'data', 0)] = 40 * MB;
    tree.aggregate();
    const s = { tree, rootId, baseDepth: 2 } as ScanState;
    const suggested = computeInsights(s, env).filter(i => i.kind === 'devJunk').flatMap(i => i.ids);
    assert.deepEqual(suggested, name === 'node_modules' ? [folder] : [], name);
  }
});
