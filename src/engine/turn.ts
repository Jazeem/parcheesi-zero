import type { GameState, Placement } from './types';
import { YARD, HOME, CAPTURE_BONUS_PIPS, HOME_BONUS_PIPS } from './types';
import { applyPlacement, cloneState, hasAnyLegalMove, legalPlacements } from './rules';

export type Rng = () => number;

export function rollDice(rng: Rng): [number, number] {
  const d1 = 1 + Math.floor(rng() * 6);
  const d2 = 1 + Math.floor(rng() * 6);
  return [d1, d2];
}

function findMostAdvancedPawn(state: GameState, color: GameState['order'][number]): number {
  let best = -1;
  let bestR = -1;
  state.players[color].pawns.forEach((r, i) => {
    if (r > YARD && r < HOME && r > bestR) {
      bestR = r;
      best = i;
    }
  });
  return best;
}

/** Rolls for the current player. `streakBase` is their consecutive-double
 *  count so far this turn-chain (0 for a brand new turn). Doubles are the
 *  only thing that grants another roll — captures/home do not. */
function performRoll(state: GameState, rng: Rng, streakBase: number): GameState {
  const color = state.order[state.turnIndex];
  const [d1, d2] = rollDice(rng);
  const isDouble = d1 === d2;
  const newStreak = isDouble ? streakBase + 1 : 0;

  let s = cloneState(state);
  s.lastRoll = [d1, d2];

  if (isDouble && newStreak >= 3) {
    const idx = findMostAdvancedPawn(s, color);
    if (idx !== -1) s.players[color].pawns[idx] = YARD;
    s.log = [...s.log, `${color} rolled three doubles in a row — a pawn is sent back to the yard.`];
    s.doubleStreak = 0;
    s.bonusMoves = [];
    s.diceQueue = [];
    // Turn advancement is left to settleUntilActionable's normal "not continuing"
    // path (doubleStreak is 0 here), so the next player isn't skipped.
    return s;
  }

  s.doubleStreak = newStreak;
  s.diceQueue = [d1, d2];
  return s;
}

export function startGame(state: GameState, rng: Rng): GameState {
  return settleUntilActionable(performRoll(state, rng, 0), rng);
}

/** Drains forced no-op impulses (forfeited dice, forfeited bonus moves, forfeited
 *  turns) until the current player has an actual decision to make, or the game
 *  is over. Pending bonus moves always take priority over leftover dice. */
function settleUntilActionable(state: GameState, rng: Rng): GameState {
  let s = state;
  while (!s.winner) {
    const color = s.order[s.turnIndex];

    if (s.bonusMoves.length > 0) {
      if (hasAnyLegalMove(s, color, [s.bonusMoves[0]])) return s;
      s = { ...cloneState(s), bonusMoves: s.bonusMoves.slice(1) };
      continue;
    }

    if (s.diceQueue.length > 0) {
      if (hasAnyLegalMove(s, color, s.diceQueue)) return s;
      s = { ...cloneState(s), diceQueue: [] };
      continue;
    }

    if (s.doubleStreak > 0) {
      s = performRoll(s, rng, s.doubleStreak);
    } else {
      s = cloneState(s);
      s.turnIndex = (s.turnIndex + 1) % s.order.length;
      s.doubleStreak = 0;
      s.bonusMoves = [];
      s = performRoll(s, rng, 0);
    }
  }
  return s;
}

/** Apply a chosen placement, then auto-resolve dice/bonus-move bookkeeping
 *  (consuming the die or bonus move, queueing new bonus moves, chaining
 *  doubles) up to the next real decision. */
export function applyTurnPlacement(state: GameState, placement: Placement, rng: Rng): GameState {
  const wasBonusMove = state.bonusMoves.length > 0;
  let s = applyPlacement(state, placement);

  if (wasBonusMove) {
    s = { ...s, bonusMoves: s.bonusMoves.slice(1) };
  } else if (placement.isSumMove) {
    s = { ...s, diceQueue: [] };
  } else {
    const q = [...s.diceQueue];
    const idx = q.indexOf(placement.dieUsed);
    if (idx !== -1) q.splice(idx, 1);
    s = { ...s, diceQueue: q };
  }

  const newBonuses: number[] = [];
  if (placement.captures.length > 0) newBonuses.push(CAPTURE_BONUS_PIPS);
  if (placement.reachesHome) newBonuses.push(HOME_BONUS_PIPS);
  if (newBonuses.length > 0) s = { ...s, bonusMoves: [...s.bonusMoves, ...newBonuses] };

  const log = [...s.log];
  if (placement.captures.length > 0) {
    log.push(
      `${placement.pawn.color} sent ${placement.captures.map((c) => c.color).join(' & ')} back to the yard! (+${CAPTURE_BONUS_PIPS} bonus move)`,
    );
  }
  if (placement.reachesHome) {
    log.push(`${placement.pawn.color} got a pawn all the way home! (+${HOME_BONUS_PIPS} bonus move)`);
  }
  s = { ...s, log };

  if (s.winner) return s;
  return settleUntilActionable(s, rng);
}

/** All distinct ways the current player could use their next move this impulse.
 *  If a bonus move (20 for a capture, 10 for reaching home) is pending, it must
 *  be used before any leftover die from the current roll. */
export function getMoveOptions(state: GameState): Placement[] {
  const color = state.order[state.turnIndex];

  if (state.bonusMoves.length > 0) {
    return legalPlacements(state, color, state.bonusMoves[0]);
  }

  const seen = new Set<number>();
  const options: Placement[] = [];
  for (const d of state.diceQueue) {
    if (seen.has(d)) continue;
    seen.add(d);
    options.push(...legalPlacements(state, color, d));
  }
  if (state.diceQueue.length === 2) {
    const [a, b] = state.diceQueue;
    const sum = a + b;
    for (const p of legalPlacements(state, color, sum)) {
      options.push({ ...p, isSumMove: true });
    }
  }
  return options;
}
