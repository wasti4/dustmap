import type { DeleteMode } from '../../shared/types';

export type CleanupMode = DeleteMode | 'emptyTrash';

export interface CleanupStatus {
  mode: CleanupMode;
  phase: 'working' | 'refresh';
  result?: { kind: 'success' | 'partial' | 'error'; finished: number; skipped: number };
  total: number;
  processed: number;
  started: number;
  updated: number;
}

/** Directory totals are from the last scan. Hide stale estimates and never predict an unknown Windows operation. */
export function estimateRemaining(done: number, total: number, elapsed: number, idle: number): number | null {
  if (done < 1 || done >= total || elapsed < 750 || idle > 5000) return null;
  return (elapsed * (total - done)) / done;
}

/** Measure the volume, and cap background growth in free space at the bytes removed from the index. */
export function freedSpace(mode: CleanupMode, before: number | null, after: number | null, removed: number) {
  if (mode === 'trash' || before == null || after == null) return 0;
  return Math.max(0, Math.min(after - before, removed));
}
