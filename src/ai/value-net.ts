import type { Color, GameState } from '../engine/types';
import { encodeState } from './features';
import { forward, type Mlp } from './mlp';
import weights from './value-net-weights.json';

const mlp = weights as Mlp;

/** P(color wins) in [0, 1], estimated by the trained value network from a
 *  single forward pass — see mcts.ts's `simulate()` for where this replaces
 *  the rollout-based leaf evaluation. */
export function valueOf(state: GameState, color: Color): number {
  return forward(mlp, encodeState(state, color));
}
