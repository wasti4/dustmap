import type { StorageApi } from '../../shared/types';

declare global {
  interface Window {
    storage?: StorageApi;
    // Lite draws the caption buttons in the page. Electron supplies its own overlay.
    dustmapWindow?: {
      send(action: 'minimize' | 'maximize' | 'close'): void;
      onMaximized(listener: (maximized: boolean) => void): () => void;
    };
  }
}

export let api: StorageApi;

/** Uses the Electron preload API, or an in-browser demo backend for UI development. */
export async function initApi(): Promise<boolean> {
  if (window.storage && !new URLSearchParams(location.search).has('demo')) {
    api = window.storage;
    return true;
  }
  const { createMockApi } = await import('./mock');
  api = createMockApi();
  return false;
}

export function engine<T>(method: string, params?: unknown): Promise<T> {
  return api.engine<T>(method, params);
}
