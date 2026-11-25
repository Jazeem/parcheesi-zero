import type { Color, GameState, Placement } from '../engine/types';
import { COLORS, HOME, HOME_ENTRANCE, LAST_RING_R, YARD } from '../engine/types';
import { absSquare, isSafeAbs, START_INDEX } from '../engine/board';
import { applyPlacement } from '../engine/rules';
import { captureProbability } from './dice-odds';

const BLOCKADE_BONUS = 18;
const CAPTURE_RISK_WEIGHT = 1.0;

function pawnValue(r: number): number {
  if (r === YARD) return 0;
  if (r === HOME) return 100;
  if (r >= HOME_ENTRANCE) return 70 + (r - HOME_ENTRANCE + 1) * 5; // home column: increasingly precious
  return r; // 0..LAST_RING_R on the shared ring
}

/** How many pips an opponent pawn at relative `oR` needs to land exactly on
 *  `targetAbs` — up to 12, since that same pawn can be walked there with
 *  both dice this impulse (one after the other, not combined into one hop;
 *  see dice-odds.ts's diceOptionsFor). */
function distanceToCapture(attackerColor: Color, oR: number, targetAbs: number): number | null {
  if (oR < 0 || oR > LAST_RING_R) return null;
  const oAbs = absSquare(attackerColor, oR);
  const dist = (targetAbs - oAbs + 68) % 68;
  if (dist < 1 || dist > 12) return null;
  if (oR + dist > LAST_RING_R) return null; // would turn into their own home column before reaching us
  return dist;
}

function blockadeSquares(state: GameState, color: Color): Set<number> {
  const counts = new Map<number, number>();
  for (const r of state.players[color].pawns) {
    if (r >= 0 && r <= LAST_RING_R) {
      const abs = absSquare(color, r);
      counts.set(abs, (counts.get(abs) ?? 0) + 1);
    }
  }
  const out = new Set<number>();
  for (const [abs, n] of counts) if (n >= 2) out.add(abs);
  return out;
}

export function evaluateState(state: GameState, me: Color): number {
  let score = 0;

  for (const c of COLORS) {
    const mine = c === me;
    const sign = mine ? 1 : -1;
    const pawns = state.players[c].pawns;

    for (const r of pawns) score += sign * pawnValue(r);

    const blockades = blockadeSquares(state, c);
    score += sign * blockades.size * BLOCKADE_BONUS;
  }

  if (state.winner === me) score += 100000;
  else if (state.winner) score -= 100000;

  // Capture-risk: for each of my exposed pawns, how likely is an opponent to hit it next roll.
  const myPawns = state.players[me].pawns;
  for (const r of myPawns) {
    if (r < 0 || r > LAST_RING_R) continue;
    const abs = absSquare(me, r);
    if (isSafeAbs(abs)) continue;
    const myBlockades = blockadeSquares(state, me);
    if (myBlockades.has(abs)) continue; // part of my own blockade, can't be captured

    const distances: number[] = [];
    for (const o of COLORS) {
      if (o === me) continue;
      for (const or_ of state.players[o].pawns) {
        const d = distanceToCapture(o, or_, abs);
        if (d !== null) distances.push(d);
      }
    }
    if (distances.length === 0) continue;
    const p = captureProbability(distances);
    score -= CAPTURE_RISK_WEIGHT * p * pawnValue(r);
  }

  return score;
}

/** One-ply heuristic policy: evaluate the resulting position after each candidate
 *  placement and pick the best, from the mover's own perspective. */
export function chooseGreedyPlacement(
  state: GameState,
  options: Placement[],
  rng: () => number,
): Placement {
  const mover = options[0].pawn.color;
  let best: Placement[] = [];
  let bestScore = -Infinity;
  for (const opt of options) {
    const next = applyPlacement(state, opt);
    const s = evaluateState(next, mover);
    if (s > bestScore + 1e-9) {
      bestScore = s;
      best = [opt];
    } else if (Math.abs(s - bestScore) <= 1e-9) {
      best.push(opt);
    }
  }
  return best[Math.floor(rng() * best.length)];
}

export const START_SQUARES = START_INDEX;
