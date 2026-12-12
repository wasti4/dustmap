import { createRoot } from 'react-dom/client';
import type { EngineEvent, OpResult } from '../../src/shared/types';
import { App } from '../../src/renderer/App';
import { createMockApi } from '../../src/renderer/lib/mock';
import { getState } from '../../src/renderer/state';
import '../../src/renderer/styles.css';

// Use the real demo index, renderer and cleanup state machine. Only the native
// operation is held open so tests can choose when progress or a result arrives.
const mock = createMockApi();
const listeners = new Set<(event: EngineEvent) => void>();
type Operation = {
  paths: string[];
  resolve: (result: OpResult) => void;
  reject: (error: Error) => void;
};
let operation: Operation | undefined;
const deferCleanup = (paths: string[]) => new Promise<OpResult>((resolve, reject) => {
  operation = { paths, resolve, reject };
});
window.storage = {
  ...mock,
  onEngineEvent(listener) {
    listeners.add(listener);
    const stop = mock.onEngineEvent(listener);
    return () => { listeners.delete(listener); stop(); };
  },
  trash: deferCleanup,
  remove: deferCleanup,
  emptyRecycleBin: (root) => deferCleanup([root]),
};
createRoot(document.getElementById('root')!).render(<App />);

const select = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const progress = () => select('[role=progressbar]');
const status = () => select('.cleanup-card [role=status]')?.textContent ?? '';
const percent = () => progress()?.getAttribute('aria-valuenow');
const onlyModal = () => document.querySelectorAll('[role=dialog][aria-modal=true]').length === 1;

function check(condition: unknown, description: string): asserts condition {
  if (!condition) throw new Error(description + '\n' + document.body.innerText.slice(-1400));
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(description: string, predicate: () => unknown) {
  const deadline = performance.now() + 8000;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  check(false, 'Timed out: ' + description);
}

function insightButton(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('.insight-rows button')]
    .find((button) => button.textContent?.trim() === label);
}

async function begin(label: string): Promise<Operation> {
  operation = undefined;
  await until(label + ' insight', () => insightButton(label));
  insightButton(label)!.click();
  const confirm = () => select<HTMLButtonElement>('.modal-footer button:last-of-type:enabled');
  await until('one confirmation dialog', () => onlyModal() && confirm());
  confirm()!.click();
  await until('one running cleanup card', () => operation && onlyModal() && progress());
  check(operation, 'Mock cleanup must be pending');
  return operation;
}

function reportHalf() {
  const total = getState().cleanup?.total ?? 0;
  check(total > 1, 'Expected multiple items from the demo index');
  const processed = Math.floor(total / 2);
  for (const listener of listeners) listener({ type: 'cleanup', data: { processed } });
  return String(Math.floor(processed * 100 / total));
}

async function runCleanupTests() {
  const failed = await begin('Clear caches');
  const expected = reportHalf();
  await until('countdown and determinate progress', () => percent() === expected && /About .+ left/.test(status()));
  check(onlyModal(), 'Progress must replace the confirmation dialog');
  const card = select('.cleanup-card');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await delay(20);
  check(card === select('.cleanup-card') && onlyModal(), 'Escape must keep an active cleanup open');
  check(document.documentElement.dataset.motion === 'reduced', 'Expected OS reduced motion to be honored');
  const canvas = select<HTMLCanvasElement>('.cleanup-card canvas')!;
  await until('progress canvas measured', () => canvas.width > 300 && canvas.height > 0);
  const pixels = canvas.toDataURL();
  await delay(140);
  check(canvas.toDataURL() === pixels, 'The reduced-motion grid must stay still at the same progress');
  check(card?.getAnimations({ subtree: true }).every((animation) => animation.playState !== 'running'),
    'Reduced motion must stop card animations');

  failed.reject(new Error('mock cleanup failed'));
  await until('error receipt', () => select('.cleanup-card[data-state=error]'));
  check(card === select('.cleanup-card') && onlyModal(), 'Error must reuse the running cleanup card');
  check(percent() === expected && status() === 'Cleanup interrupted', 'Error must preserve completed progress');
  select<HTMLButtonElement>('.cleanup-card button')!.click();
  await until('error receipt dismissed', () => !select('[role=dialog]'));

  const empty = await begin('Empty Recycle Bin');
  await until('indeterminate Windows wait', () => status() === 'Waiting for Windows…');
  check(percent() === null, 'A shell operation with unknown progress must have no percentage');
  const waitingCard = select('.cleanup-card');
  empty.resolve({ ok: empty.paths, failed: [] });
  await until('success receipt', () => select('.cleanup-card[data-state=success]'));
  check(waitingCard === select('.cleanup-card') && onlyModal(), 'Success must reuse the waiting cleanup card');
  check(percent() === '100' && /^Finished in /.test(status()), 'Only success reaches 100 percent and shows elapsed time');
  await until('success receipt auto-dismissed', () => !select('[role=dialog]'));
  await until('one success toast', () => document.querySelectorAll('.toast-success').length === 1);
}

Object.assign(globalThis, { runCleanupTests });
