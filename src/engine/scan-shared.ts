import { CAT_COUNT, Cat } from '../shared/types';
import { Tree, F_DIR } from './tree';
import { dirContext, fileCategory } from './classify';
import type { WalkStats } from './walk';

export function newWalkStats(): WalkStats {
  return { files: 0, dirs: 0, bytes: 0, errors: 0, path: '', cats: new Float64Array(CAT_COUNT), cancelled: false };
}

/** Assigns contexts/categories top-down (used after the MFT reader built the tree). */
export function classifyTree(tree: Tree, rootId: number, rootCtx: number, baseDepth: number) {
  const { first, next, flags, names, ctx, cat, size } = tree;
  ctx[rootId] = rootCtx;
  const stack: number[] = [rootId, baseDepth];
  while (stack.length) {
    const depth = stack.pop()!;
    const id = stack.pop()!;
    const pctx = ctx[id];
    const pname = names[id].toLowerCase();
    const atRoot = depth === 0;
    for (let c = first[id]; c !== -1; c = next[c]) {
      const lower = names[c].toLowerCase();
      if (flags[c] & F_DIR) {
        const cc = dirContext(pctx, lower, depth + 1, pname);
        ctx[c] = cc;
        cat[c] = (cc & 15) - 1 >= 0 ? (cc & 15) - 1 : Cat.other;
        stack.push(c, depth + 1);
      } else {
        cat[c] = fileCategory(pctx, lower, size[c], atRoot);
      }
    }
  }
}
