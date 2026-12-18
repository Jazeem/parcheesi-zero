import type { Color, GameState } from '../engine/types';
import { encodeState } from './features';
import { forward, type Mlp } from './mlp';
import weights from './value-net-weights.json';

const mlp = weights as Mlp;

export type ValueFn = (state: GameState, color: Color) => number;

/** Pure — safe for both the browser bundle and Node scripts. Node-only
 *  loading of an arbitrary weights file (candidate nets, benchmark
 *  snapshots) lives in scripts/load-value-fn.ts instead, since a top-level
 *  `fs` import here breaks the Vite browser bundle even if unused at
 *  runtime (readFileSync-based). */
export function makeValueFn(net: Mlp): ValueFn {
  return (state, color) => forward(net, encodeState(state, color));
}

/** P(color wins) in [0, 1], estimated by the live value network
 *  (`value-net-weights.json`, bundled at build time) from a single forward
 *  pass. The leaf evaluation of the expectimax search. */
export const valueOf: ValueFn = makeValueFn(mlp);
