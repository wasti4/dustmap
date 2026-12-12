// Run from the repository root with node scripts/bench-browse.mjs [baseline-git-ref].
// Only the in-memory operations are timed. Setup, IPC and rendering are excluded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { relative } from 'node:path';
import { build, version } from 'esbuild';

async function engine(ref) {
  const result = await build({
    stdin: {
      contents: "export { Tree, F_DIR } from './src/engine/tree'; export { children } from './src/engine/query';",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    plugins: ref ? [{
      name: 'baseline',
      setup(plugin) {
        plugin.onLoad({ filter: /\.ts$/ }, ({ path }) => {
          const file = relative(process.cwd(), path).replaceAll('\\', '/');
          return { contents: execFileSync('git', ['show', ref + ':' + file]), loader: 'ts' };
        });
      },
    }] : [],
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

function browse(api, count, sort) {
  const tree = new api.Tree(count + 1);
  tree.root = tree.add(-1, 'root', api.F_DIR);
  let seed = 48527;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let i = 0; i < count; i++) {
    const id = tree.add(tree.root, 'file' + random() + '.log', 0);
    tree.alloc[id] = random() % 1_000_000;
    tree.size[id] = random() % 1_000_000;
  }
  tree.aggregate();
  const state = { tree, rootId: tree.root };
  const query = { id: tree.root, sort, metric: 'alloc', offset: 0 };
  const start = performance.now();
  const first = api.children(state, { ...query, limit: 200 });
  const middle = performance.now();
  const second = api.children(state, { ...query, limit: 400 });
  const end = performance.now();
  assert.equal(first.total, count);
  assert.equal(first.items.length, 200);
  assert.equal(second.items.length, 400);
  assert.deepEqual(first.items, second.items.slice(0, 200));
  assert.equal(first.restValue, second.restValue + second.items.slice(200).reduce((sum, n) => sum + n.alloc, 0));
  return { result: [first, second], times: { first200: middle - start, repeat400: end - middle } };
}

function updateIndex(api, folders) {
  const count = 20_000;
  const tree = new api.Tree(count + folders + 1);
  tree.root = tree.add(-1, 'root', api.F_DIR);
  const selected = [];
  let parent = tree.root;
  for (let i = 0; i < count; i++) {
    if (folders && i % (count / folders) === 0) parent = tree.add(tree.root, 'dir' + i, api.F_DIR);
    const id = tree.add(parent, 'file' + i, 0);
    tree.alloc[id] = 4096;
    tree.size[id] = 2000;
    tree.mtime[id] = i + 1;
    if (i % 2 === 0) selected.push(id);
  }
  tree.aggregate();
  const start = performance.now();
  if (tree.removeMany) tree.removeMany(selected);
  else for (const id of selected) tree.remove(id);
  const elapsed = performance.now() - start;
  const root = tree.root;
  assert.equal(tree.aFiles[root], count / 2);
  assert.equal(tree.aDirs[root], folders);
  assert.equal(tree.aSize[root], count / 2 * 2000);
  assert.equal(tree.aAlloc[root], count / 2 * 4096);
  assert.equal(tree.aLast[root], count);
  for (const id of selected) assert.ok(!tree.alive(id));
  const parents = folders ? tree.childIds(root) : [root];
  const remaining = parents.flatMap((id) => tree.childIds(id));
  assert.equal(remaining.length, count / 2);
  assert.ok(remaining.every((id) => tree.alive(id)));
  return { result: remaining, times: { update: elapsed } };
}

const implementations = [{ label: 'working tree', api: await engine() }];
if (process.argv[2]) implementations.unshift({ label: 'baseline', api: await engine(process.argv[2]) });
const samples = 6;
console.log(os.version(), os.release(), os.arch(), os.cpus()[0].model, os.cpus().length, 'logical CPUs');
console.log('Node', process.version, 'esbuild', version, 'locale', Intl.Collator().resolvedOptions().locale);
console.log('Baseline', process.argv[2] ?? 'none', '· 1 warm-up +', samples, 'measured runs · times in ms');

function benchmark(label, measure) {
  const trials = implementations.map((impl) => ({ ...impl, samples: {} }));
  for (let i = 0; i <= samples; i++) {
    let reference;
    for (const trial of i % 2 ? [...trials].reverse() : trials) {
      const { result, times } = measure(trial.api);
      if (reference) assert.deepEqual(result, reference);
      reference = result;
      if (i > 0) for (const [name, ms] of Object.entries(times)) (trial.samples[name] ??= []).push(ms);
    }
  }
  console.log(label);
  const rows = [];
  for (const trial of trials) {
    for (const [operation, values] of Object.entries(trial.samples)) {
      values.sort((a, b) => a - b);
      const median = (values[samples / 2 - 1] + values[samples / 2]) / 2;
      rows.push({ version: trial.label, operation, median: median.toFixed(3), min: values[0].toFixed(3), max: values.at(-1).toFixed(3) });
    }
  }
  console.table(rows);
}

benchmark('Natural name order, 10,000 files, offset 0', (api) => browse(api, 10_000, 'name'));
benchmark('Allocation order, 100,000 files, offset 0', (api) => browse(api, 100_000, 'value'));
benchmark('Remove 10,000 of 20,000 index entries in one folder', (api) => updateIndex(api, 0));
benchmark('Remove 10,000 of 20,000 index entries in 1,000 folders', (api) => updateIndex(api, 1_000));
