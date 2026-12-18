import { readFileSync } from 'fs';
import type { Mlp } from '../src/ai/mlp';
import { makeValueFn, type ValueFn } from '../src/ai/value-net';

/** Loads an arbitrary value-net weights JSON file from disk at runtime (not
 *  a static import, since the path isn't known until runtime) — used to
 *  build value functions for frozen-opponent policies or round-to-round
 *  snapshot comparisons, independent of the live `valueOf` export. Node-only
 *  (readFileSync) — kept out of src/ai so importing it never breaks the Vite
 *  browser bundle.
 *
 *  A comma-separated list of paths builds an ensemble: the mean of the
 *  nets' values. */
export function loadValueFn(path: string): ValueFn {
  const paths = path.split(',');
  const fns = paths.map((p) => makeValueFn(JSON.parse(readFileSync(p, 'utf8')) as Mlp));
  if (fns.length === 1) return fns[0];
  return (state, color) => {
    let sum = 0;
    for (const f of fns) sum += f(state, color);
    return sum / fns.length;
  };
}
