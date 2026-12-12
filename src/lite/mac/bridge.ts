import type { EngineEvent, OpResult, ScanRequest, StorageApi } from '../../shared/types';

declare const MAC_WORKER: string;
declare const webkit: {
  messageHandlers: { dustmap: { postMessage(body: object): Promise<unknown> } };
};
function call<T>(method: string, data: object = {}) {
  return webkit.messageHandlers.dustmap.postMessage({ method, ...data }) as Promise<T>;
}
const listeners = new Set<(event: EngineEvent) => void>();
const emit = (event: EngineEvent) => listeners.forEach((cb) => cb(event));
const pending = new Map<number, { resolve: (v: never) => void; reject: (error: Error) => void }>();
let worker: Worker | undefined;
let request = 0;
let active = 0;
const source = URL.createObjectURL(new Blob([MAC_WORKER], { type: 'text/javascript' }));

function reset() {
  worker?.terminate();
  worker = undefined;
  if (active) void call('cancel', { scanId: active }).catch(() => {});
  active = 0;
  for (const p of pending.values()) p.reject(new Error('engine-exited'));
  pending.clear();
}

async function scan({ root }: ScanRequest) {
  reset();
  const scanId = active = ++request;
  const w = worker = new Worker(source);
  const fail = () => {
    if (worker !== w) return;
    reset();
    emit({ type: 'error', data: { scanId, message: 'scan-failed' } });
  };
  w.onerror = fail;
  w.onmessage = async ({ data }) => {
    if (w !== worker) return;
    if (data.read) {
      try {
        const block = await call<string>('read', { scanId });
        if (w === worker) w.postMessage({ block });
      } catch { fail(); }
    } else if (data.type) {
      if (data.type === 'done') active = 0;
      emit(data);
    } else {
      const p = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) p?.reject(new Error(data.error));
      else p?.resolve(data.result as never);
    }
  };
  try {
    const scope = await call('scan', { path: root, scanId });
    if (w === worker) w.postMessage({ scope, scanId });
  } catch { fail(); }
  return { scanId };
}

const cleanup = (paths: string[], mode: string) => call<OpResult>('cleanup', { paths, mode });
window.addEventListener('dustmap-progress', (event) => {
  const processed = (event as CustomEvent<number>).detail;
  if (Number.isSafeInteger(processed)) emit({ type: 'cleanup', data: { processed } });
});

window.storage = {
  startup: () => call('startup'),
  drives: () => call('drives'),
  chooseFolder: () => call('chooseFolder'),
  pathForFile: (file) => call<string>('dropped', { name: file.name }),
  openDiskAccessSettings: () => call('diskAccess'),
  relaunchElevated: async () => false,
  diskCleanup: async () => {},
  async engine<T>(method: string, params?: unknown): Promise<T> {
    if (method === 'scan') return scan(params as ScanRequest) as Promise<T>;
    if (method === 'cancel' || method === 'reset') { reset(); return true as T; }
    if (!worker) throw new Error('no scan');
    return new Promise((resolve, reject) => {
      pending.set(++request, { resolve, reject });
      worker!.postMessage({ id: request, method, params });
    });
  },
  onEngineEvent(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  openPath: (path) => call('open', { path }),
  reveal: (path) => call('reveal', { path }),
  copyText: (text) => call('copy', { text }),
  trash: (paths) => cleanup(paths, 'trash'),
  remove: (paths, mode) => cleanup(paths, mode),
  emptyRecycleBin: (path) => cleanup([path], 'emptyTrash'),
  space: (path) => call('space', { path }),
  setChrome: ({ dark }) => call('theme', { dark }),
} satisfies StorageApi;

// Report the free space in the header for native window dragging. The search
// field and buttons are always handled by the web view.
const drag = new ResizeObserver(([entry]) => {
  const { left, right } = entry.target.getBoundingClientRect();
  void call('caption', { left, right });
});
const observer = new MutationObserver(() => {
  const spacer = document.querySelector('.tb-spacer');
  if (spacer) { drag.observe(spacer); observer.disconnect(); }
});
observer.observe(document, { childList: true, subtree: true });
