import type { Color, GameState } from '../engine/types';
import { YARD, HOME, HOME_ENTRANCE, HOME_COLUMN_LENGTH, LAST_RING_R, FULL_TRACK } from '../engine/types';
import { absSquare, START_INDEX } from '../engine/board';

const PLAYER_COUNT = 4;
const RING_SQUARES = FULL_TRACK; // 68 shared-ring squares

/** 68 ring squares x 4 (rotated) players, + 7 home-column depths x 4 players,
 *  + a yard count and a finished count per player, + a 4-way next-mover
 *  one-hot, + 1 doubleStreak scalar. */
export const FEATURE_COUNT =
  RING_SQUARES * PLAYER_COUNT + HOME_COLUMN_LENGTH * PLAYER_COUNT + PLAYER_COUNT + PLAYER_COUNT + PLAYER_COUNT + 1;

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

/** Encodes `state` from `perspective`'s point of view, for use as a value
 *  network's input. Only ever called at a dice-independent checkpoint (see
 *  settleUntilActionableOrRoll in engine/turn.ts) — `diceQueue`/`bonusMoves`
 *  are always empty there, so they carry no information and are excluded.
 *
 *  The shared ring is a board-occupancy grid (one slot per physical square x
 *  rotated-player), not a per-pawn feature list. This makes two useful
 *  invariances explicit instead of something the net has to infer from data:
 *  individual pawns of the same color are interchangeable (a fixed pawn-index
 *  scheme would force the net to learn that pawn0=5,pawn1=10 and
 *  pawn0=10,pawn1=5 mean the same thing), and a square's identity (e.g.
 *  whether it's safe) is implicit in which input slot lights up rather than
 *  needing its own flag. Square indices are perspective-relative (0 = my own
 *  start square), matching the old perspectiveAbs rotation, so the
 *  representation doesn't depend on which physical seat `perspective` sits
 *  in. Each slot holds 0 (empty), 0.5 (one pawn), or 1 (a blockade — the
 *  maximum two same-color pawns ever share a square).
 *
 *  The yard, home column, and finished counts have no cross-player spatial
 *  interaction (captures/blockades only happen on the shared ring), so they
 *  stay simple per-player counts instead of a grid. */
export function encodeState(state: GameState, perspective: Color): number[] {
  const rotated = rotatedOrder(state, perspective);

  const ringCounts: number[][] = Array.from({ length: RING_SQUARES }, () => new Array(PLAYER_COUNT).fill(0));
  const homeCounts: number[][] = Array.from({ length: HOME_COLUMN_LENGTH }, () => new Array(PLAYER_COUNT).fill(0));
  const yardCounts = new Array(PLAYER_COUNT).fill(0);
  const finishedCounts = new Array(PLAYER_COUNT).fill(0);

  for (let slot = 0; slot < rotated.length; slot++) {
    const color = rotated[slot];
    for (const r of state.players[color].pawns) {
      if (r === YARD) {
        yardCounts[slot]++;
      } else if (r >= 0 && r <= LAST_RING_R) {
        const abs = absSquare(color, r);
        const relSquare = (abs - START_INDEX[perspective] + FULL_TRACK) % FULL_TRACK;
        ringCounts[relSquare][slot]++;
      } else if (r >= HOME_ENTRANCE && r < HOME) {
        homeCounts[r - HOME_ENTRANCE][slot]++;
      } else if (r === HOME) {
        finishedCounts[slot]++;
      }
    }
  }

  const features: number[] = [];
  for (let sq = 0; sq < RING_SQUARES; sq++) {
    for (let slot = 0; slot < PLAYER_COUNT; slot++) features.push(Math.min(ringCounts[sq][slot] / 2, 1));
  }
  for (let d = 0; d < HOME_COLUMN_LENGTH; d++) {
    for (let slot = 0; slot < PLAYER_COUNT; slot++) features.push(homeCounts[d][slot] / 4);
  }
  for (let slot = 0; slot < PLAYER_COUNT; slot++) features.push(yardCounts[slot] / 4);
  for (let slot = 0; slot < PLAYER_COUNT; slot++) features.push(finishedCounts[slot] / 4);

  const nextMover =
    state.doubleStreak > 0 ? state.order[state.turnIndex] : state.order[(state.turnIndex + 1) % state.order.length];
  for (const color of rotated) features.push(color === nextMover ? 1 : 0);

  features.push(state.doubleStreak / 2);

  return features;
}
