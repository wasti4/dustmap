import { macDecoder } from '../../engine/mac-records';
import { newWalkStats } from '../../engine/scan-shared';
import { contextForPath } from '../../engine/classify';
import { summary } from '../../engine/query';
import { Tree, F_DIR } from '../../engine/tree';
import type { ScanState } from '../../engine/scanner';
import type { ScanProgress } from '../../shared/types';

type Scope = Pick<ScanState, 'root' | 'total' | 'free' | 'isVolume'> & NonNullable<ScanState['mac']>;

/** Assemble a single mac-walker stream. Only publish a complete, validated index. */
export class MacIndex {
  readonly state: ScanState;
  private readonly stats = newWalkStats();
  private readonly decoder: ReturnType<typeof macDecoder>;
  private readonly utf8 = new TextDecoder('utf-8', { fatal: true });
  private readonly started = Date.now();
  private pending = '';

  constructor(id: number, scope: Scope) {
    const { root, isVolume, total, free, volume, trashPath, cacheRoots } = scope;
    const { ctx, depth } = contextForPath(root, 'darwin', volume);
    const tree = new Tree(4096, '/');
    tree.root = tree.add(-1, root, F_DIR);
    tree.ctx[tree.root] = ctx;
    this.state = {
      id, root, rootId: tree.root, isVolume, total, free, mac: { volume, trashPath, cacheRoots },
      tree, baseDepth: depth, mode: 'walk', errors: 0, ms: 0, scannedAt: 0, insights: null,
    };
    this.decoder = macDecoder(tree, tree.root, depth, this.stats);
  }

  append(bytes: Uint8Array) {
    const lines = (this.pending + this.utf8.decode(bytes, { stream: true })).split('\n');
    this.pending = lines.pop()!;
    if (this.pending.length > 65536) throw new Error('oversized-record');
    for (const line of lines) this.decoder.consume(line);
  }

  progress(): ScanProgress {
    const { id, isVolume, total, free } = this.state;
    const { files, dirs, bytes, cats } = this.stats;
    return {
      scanId: id, mode: 'walk', phase: 'walk', total, free, files, dirs, bytes,
      fraction: isVolume && total > free ? Math.min(0.99, bytes / (total - free)) : -1,
      path: this.decoder.currentPath(), cats: Array.from(cats),
    };
  }

  finish() {
    this.pending += this.utf8.decode();
    if (this.pending) this.decoder.consume(this.pending);
    if (!this.decoder.ended()) throw new Error('incomplete-scan');
    const s = this.state;
    s.tree.aggregate(s.rootId);
    s.tree.compact();
    s.errors = this.stats.errors;
    s.macBulkEntries = this.stats.bulkEntries;
    s.scannedAt = Date.now();
    s.ms = s.scannedAt - this.started;
    return summary(s, 'unknown');
  }
}
