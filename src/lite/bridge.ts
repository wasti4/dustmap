// Installed only in the packaged WebView2 page, before React starts.
import type { EngineEvent, ScanRequest, StartupInfo, StorageApi } from '../shared/types';

interface WebView {
  postMessage(data: unknown): void;
  postMessageWithAdditionalObjects(data: unknown, files: File[]): void;
  addEventListener(type: 'message', fn: (e: MessageEvent) => void): void;
  addEventListener(type: 'sharedbufferreceived', fn: (e: {
    getBuffer(): ArrayBuffer; additionalData: { id: number; meta: unknown };
  }) => void): void;
  releaseBuffer(buffer: ArrayBuffer): void;
}
const view = (window as unknown as { chrome: { webview: WebView } }).chrome.webview;
const subscribers = new Set<(event: EngineEvent) => void>();
const emit = (ev: EngineEvent) => subscribers.forEach((fn) => fn(ev));
type Reply = { resolve: (v: never) => void; reject: (error: Error) => void };
const requests = new Map<number, Reply>();
const queries = new Map<number, Reply>();
let id = 0;
let worker: Worker | undefined;
let reading = 0;
let startup: StartupInfo & { env: NodeJS.ProcessEnv; accessTracking: string };

function invoke<T>(method: string, params: object = {}, file?: File): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = { id: ++id, method, ...params };
    requests.set(id, { resolve, reject });
    if (file) view.postMessageWithAdditionalObjects(request, [file]);
    else view.postMessage(request);
  });
}

function settle(map: Map<number, Reply>, reply: { id: number; error?: string; result: never }) {
  const pending = map.get(reply.id);
  map.delete(reply.id);
  if (reply.error) pending?.reject(new Error(reply.error));
  else pending?.resolve(reply.result);
}

let windowChanged: ((maximized: boolean) => void) | undefined;
window.dustmapWindow = {
  send(action) { view.postMessage({ method: action }); },
  onMaximized(listener) {
    windowChanged = listener;
    view.postMessage({ method: 'windowState' });
    return () => { windowChanged = undefined; };
  },
};

view.addEventListener('message', ({ data }) => {
  if (data.type === 'windowState') return windowChanged?.(data.maximized);
  if (data.type === 'cleanup') emit(data);
  else settle(requests, data);
});
view.addEventListener('sharedbufferreceived', (e) => {
  const { id, meta } = e.additionalData;
  const shared = e.getBuffer();
  try {
    if (worker && id === reading) {
      // The native view is read-only. Transfer one writable copy for NTFS fixups.
      const block = shared.slice(0);
      worker.postMessage({ block, meta, id }, [block]);
    }
  } finally {
    view.releaseBuffer(shared);
  }
});

function reset() {
  worker?.terminate();
  worker = undefined;
  if (reading) view.postMessage({ method: 'cancel', id: reading });
  reading = 0;
  queries.forEach((q) => q.reject(new Error('engine-exited')));
  queries.clear();
}

function start(params: ScanRequest) {
  reset();
  const w = new Worker('./worker.js');
  worker = w;
  w.onerror = () => {
    if (w !== worker) return;
    reset();
    emit({ type: 'error', data: { scanId: -1, message: 'engine-crashed' } });
  };
  w.onmessage = async ({ data }) => {
    if (worker !== w) return;
    if (data.ack) view.postMessage({ method: 'ack', id: data.ack });
    else if (data.native) {
      const { method, path, turbo } = data.native;
      if (method !== 'read' && method !== 'space' && method !== 'stat') return;
      const reply = invoke(method, { path, turbo });
      if (method === 'read') reading = id;
      try {
        const result = await reply;
        if (worker === w) w.postMessage({ response: data.id, result });
      } catch {
        if (worker === w) w.postMessage({ response: data.id, error: 'read-failed' });
      } finally {
        if (worker === w && method === 'read') reading = 0;
      }
    } else if (data.type) emit(data);
    else settle(queries, data);
  };
  const scanId = ++id;
  w.postMessage({ scanId, params, env: startup.env, tracking: startup.accessTracking });
  return { scanId };
}

window.storage = {
  startup: async () => (startup = await invoke<typeof startup>('startup')),
  drives: () => invoke('drives'),
  openDiskAccessSettings: async () => {},
  relaunchElevated: (path) => invoke('elevate', { path }),
  chooseFolder: () => invoke('chooseFolder'),
  pathForFile: (file) => invoke<string>('dropped', {}, file),
  async engine<T>(method: string, params?: unknown): Promise<T> {
    if (method === 'scan') return start(params as ScanRequest) as T;
    if (method === 'reset' || method === 'cancel') {
      reset();
      return true as T;
    }
    if (!worker) throw new Error('no scan');
    return new Promise((resolve, reject) => {
      queries.set(++id, { resolve, reject });
      worker!.postMessage({ id, method, params });
    });
  },
  onEngineEvent(cb) { subscribers.add(cb); return () => subscribers.delete(cb); },
  openPath: (path) => invoke('openPath', { path }),
  reveal: (path) => invoke('reveal', { path }),
  copyText: (text) => invoke('copyText', { text }),
  trash: (paths) => invoke('cleanup', { mode: 'trash', paths }),
  remove: (paths, mode) => invoke('cleanup', { mode, paths }),
  emptyRecycleBin: (path) => invoke('cleanup', { mode: 'emptyTrash', paths: [path] }),
  diskCleanup: (path) => invoke('diskCleanup', { path }),
  space: (path) => invoke('space', { path }),
  setChrome: ({ dark }) => invoke('theme', { dark }),
} satisfies StorageApi;
