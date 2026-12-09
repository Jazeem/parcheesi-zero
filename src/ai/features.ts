import type { Color, GameState } from '../engine/types';
import { YARD, HOME, HOME_ENTRANCE, HOME_COLUMN_LENGTH, LAST_RING_R, FULL_TRACK } from '../engine/types';
import { absSquare, START_INDEX } from '../engine/board';
import { exposedPawnCounts } from '../engine/rules';

const PLAYER_COUNT = 4;
const RING_SQUARES = FULL_TRACK; // 68 shared-ring squares

/** 68 ring squares x 4 (rotated) players, + 7 home-column depths x 4 players,
 *  + a yard count and a finished count per player, + a 4-way next-mover
 *  one-hot, + 1 doubleStreak scalar, + four backgammon-inspired strategic
 *  summaries per rotated player (exposure, blockade count, race progress),
 *  + 1 whole-board contact-phase scalar. See the comment on `encodeState`
 *  for why these four are the ones added. */
export const FEATURE_COUNT =
  RING_SQUARES * PLAYER_COUNT +
  HOME_COLUMN_LENGTH * PLAYER_COUNT +
  PLAYER_COUNT +
  PLAYER_COUNT +
  PLAYER_COUNT +
  1 +
  PLAYER_COUNT * 3 +
  1;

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
 *  stay simple per-player counts instead of a grid.
 *
 *  The occupancy grid encodes square identity but not any of the derived
 *  judgments a strong player makes about it — whether a pawn on it is at
 *  capture risk, whether it's part of a blockade, how far along its owner's
 *  race is overall. Nothing stops the net from learning these from the raw
 *  grid given enough data, but backgammon's value-net lineage (TD-Gammon,
 *  GNU Backgammon) found that spelling out the equivalent judgments as their
 *  own input features — blot/hit risk, anchor strength, pip count — trains
 *  faster and generalizes better at the small-to-medium data scale this
 *  project operates at, since the net no longer has to rediscover the
 *  judgment from positional correlations alone. Four such features are added
 *  per rotated player slot, then one whole-board scalar:
 *   - exposure: fraction (0-1) of that color's ring pawns sitting on a
 *     non-safe square within a single opponent die roll of being captured
 *     (see `exposedPawnCounts` in engine/rules.ts for the exact definition
 *     and its deliberate simplifications).
 *   - blockades: how many squares (0, 1, or 2) that color currently holds as
 *     a 2-pawn blockade, scaled to 0-1 — already implicit in the occupancy
 *     grid's 0.5/1 distinction, but surfaced as its own scalar so the net
 *     doesn't have to learn to count it across 68 square-slots.
 *   - raceProgress: that color's mean fractional progress toward home across
 *     its 4 pawns (YARD=0 .. HOME=1) — a pip-count analog.
 *   - contactPhase (once, not per player): fraction of all 16 pawns still on
 *     the shared ring, where captures remain possible at all. Low values
 *     signal a race-like endgame; backgammon nets treat race and contact
 *     positions differently since the relevant judgment shifts between them. */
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

  const exposed = exposedPawnCounts(state);
  for (const color of rotated) features.push(exposed[color] / 4);

  for (let slot = 0; slot < PLAYER_COUNT; slot++) {
    let blockadeSquares = 0;
    for (let sq = 0; sq < RING_SQUARES; sq++) {
      if (ringCounts[sq][slot] >= 2) blockadeSquares++;
    }
    features.push(blockadeSquares / 2);
  }

  for (const color of rotated) {
    let totalProgress = 0;
    for (const r of state.players[color].pawns) totalProgress += (r + 1) / (HOME + 1);
    features.push(totalProgress / 4);
  }

  let ringPawns = 0;
  for (const color of rotated) {
    for (const r of state.players[color].pawns) if (r >= 0 && r <= LAST_RING_R) ringPawns++;
  }
  features.push(ringPawns / (PLAYER_COUNT * 4));

  return features;
}
