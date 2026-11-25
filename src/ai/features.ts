import type { Color, GameState } from '../engine/types';
import { YARD, HOME, HOME_ENTRANCE, LAST_RING_R } from '../engine/types';
import { absSquare, isSafeAbs, START_INDEX } from '../engine/board';
import { isPawnInBlockade } from '../engine/rules';

const FEATURES_PER_PAWN = 8;
const PAWNS_PER_PLAYER = 4;
const PLAYER_COUNT = 4;

/** 4 players x 4 pawns x 8 features, + a 4-way next-mover one-hot, + 1 doubleStreak scalar. */
export const FEATURE_COUNT = PLAYER_COUNT * PAWNS_PER_PLAYER * FEATURES_PER_PAWN + PLAYER_COUNT + 1;

/** `perspective` first, then the rest of `state.order` in turn-sequence order
 *  (not the fixed COLORS order) — so the same input slot always means "me"
 *  regardless of which physical color seat `perspective` occupies. */
function rotatedOrder(state: GameState, perspective: Color): Color[] {
  const order = state.order;
  const start = order.indexOf(perspective);
  const rotated: Color[] = [];
  for (let k = 0; k < order.length; k++) rotated.push(order[(start + k) % order.length]);
  return rotated;
}

/** 8 features for one pawn: 4 mutually-exclusive region flags (yard/ring/home
 *  column/finished), a progress-within-region scalar, a perspective-frame
 *  absolute ring position (lets the network relate pawns of different colors
 *  on one shared scale instead of requiring it to infer each color's own
 *  START_INDEX offset from outcomes alone), a blockade-membership flag, and
 *  an on-a-safe-square flag. The last three are 0 off the shared ring, where
 *  they don't apply. */
function encodePawn(state: GameState, color: Color, index: number, perspective: Color): number[] {
  const r = state.players[color].pawns[index];
  const inYard = r === YARD ? 1 : 0;
  const onRing = r >= 0 && r <= LAST_RING_R ? 1 : 0;
  const inHomeColumn = r >= HOME_ENTRANCE && r < HOME ? 1 : 0;
  const finished = r === HOME ? 1 : 0;

  let regionProgress = 0;
  if (onRing) regionProgress = r / LAST_RING_R;
  else if (inHomeColumn) regionProgress = (r - HOME_ENTRANCE) / (HOME - HOME_ENTRANCE);

  let perspectiveAbs = 0;
  let blockade = 0;
  let safe = 0;
  if (onRing) {
    const abs = absSquare(color, r);
    perspectiveAbs = ((abs - START_INDEX[perspective] + 68) % 68) / 67;
    blockade = isPawnInBlockade(state, color, index) ? 1 : 0;
    safe = isSafeAbs(abs) ? 1 : 0;
  }

  return [inYard, onRing, inHomeColumn, finished, regionProgress, perspectiveAbs, blockade, safe];
}

/** Encodes `state` from `perspective`'s point of view, for use as a value
 *  network's input. Only ever called at a dice-independent checkpoint (see
 *  settleUntilActionableOrRoll in engine/turn.ts) — `diceQueue`/`bonusMoves`
 *  are always empty there, so they carry no information and are excluded.
 *  "Which rotated slot moves next" and that mover's `doubleStreak`, by
 *  contrast, ARE already fully determined pre-roll (not random) and are
 *  included as the two global features. Pure: never mutates `state`. */
export function encodeState(state: GameState, perspective: Color): number[] {
  const rotated = rotatedOrder(state, perspective);
  const features: number[] = [];

  for (const color of rotated) {
    for (let i = 0; i < PAWNS_PER_PLAYER; i++) {
      features.push(...encodePawn(state, color, i, perspective));
    }
  }

  const nextMover =
    state.doubleStreak > 0 ? state.order[state.turnIndex] : state.order[(state.turnIndex + 1) % state.order.length];
  for (const color of rotated) features.push(color === nextMover ? 1 : 0);

  features.push(state.doubleStreak / 2);

  return features;
}
