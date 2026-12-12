import type { ScanState } from './scanner';
import type { InsightKind } from '../shared/types';
import * as Q from './query';

export function readQueries(need: () => ScanState, env?: NodeJS.ProcessEnv) {
  return {
    children: (p: Parameters<typeof Q.children>[1]) => Q.children(need(), p),
    detail: (p: { id: number }) => Q.detail(need(), p.id),
    treemap: (p: Parameters<typeof Q.treemap>[1]) => Q.treemap(need(), p),
    topFiles: (p: Parameters<typeof Q.topFiles>[1]) => Q.topFiles(need(), p),
    search: (p: Parameters<typeof Q.search>[1]) => Q.search(need(), p),
    stale: (p: Parameters<typeof Q.stale>[1]) => Q.stale(need(), p),
    fileTypes: (p: Parameters<typeof Q.fileTypes>[1]) => Q.fileTypes(need(), p),
    insights() {
      const s = need();
      s.insights ??= Q.computeInsights(s, env);
      return s.insights;
    },
    insightItems(p: { kind: InsightKind }) {
      const s = need();
      s.insights ??= Q.computeInsights(s, env);
      return Q.insightItems(s, p.kind);
    },
    paths: (p: { ids: number[] }) => p.ids.map((id) => (need().tree.alive(id) ? need().tree.path(id) : null)),
  };
}
