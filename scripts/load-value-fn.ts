import { readFileSync } from 'fs';
import type { Mlp } from '../src/ai/mlp';
import { makeValueFn, type ValueFn } from '../src/ai/value-net';

/** Loads an arbitrary value-net weights JSON file from disk at runtime (not
 *  a static import, since the path isn't known until runtime) — used to
 *  build value functions for frozen-opponent policies or round-to-round
 *  snapshot comparisons, independent of the live `valueOf` export. Node-only
 *  (readFileSync) — kept out of src/ai so importing it never breaks the Vite
 *  browser bundle. */
export function loadValueFn(path: string): ValueFn {
  const net = JSON.parse(readFileSync(path, 'utf8')) as Mlp;
  return makeValueFn(net);
}
