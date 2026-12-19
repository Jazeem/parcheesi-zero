import type { GameState, Placement } from './types';
import { YARD, HOME_ENTRANCE, CAPTURE_BONUS_PIPS, HOME_BONUS_PIPS } from './types';
import { applyPlacement, cloneState, hasAnyLegalMove, legalPlacements, isPawnInBlockade, EXIT_ROLL } from './rules';

export type Rng = () => number;

export function rollDice(rng: Rng): [number, number] {
  const d1 = 1 + Math.floor(rng() * 6);
  const d2 = 1 + Math.floor(rng() * 6);
  return [d1, d2];
}

// Capped so that the AI's thousands of simulated rollouts per decision never
// accumulate an ever-growing log array to copy on every single move. logSeq
// tracks the uncapped total separately (see its doc comment on GameState) so
// a UI can tell entries were dropped instead of just seeing log stop growing.
const LOG_CAP = 80;
function appendLog(state: GameState, entry: string): GameState {
  const next = [...state.log, entry];
  const log = next.length > LOG_CAP ? next.slice(next.length - LOG_CAP) : next;
  return { ...state, log, logSeq: state.logSeq + 1 };
}

/** The three-doubles penalty target: the most advanced pawn still on the
 *  shared ring. Pawns in their private home column are safe; with no pawn on
 *  the ring, nothing is sent back. */
function findMostAdvancedPawn(state: GameState, color: GameState['order'][number]): number {
  let best = -1;
  let bestR = -1;
  state.players[color].pawns.forEach((r, i) => {
    if (r > YARD && r < HOME_ENTRANCE && r > bestR) {
      bestR = r;
      best = i;
    }
  });
  return best;
}

/** Rolls for the current player. `streakBase` is their consecutive-double
 *  count so far this turn-chain (0 for a brand new turn). Doubles are the
 *  only thing that grants another roll — captures/home do not. Exported so
 *  the AI search can draw the one genuinely random step in an otherwise
 *  deterministic chain of settling (see settleUntilActionableOrRoll). */
export function performRoll(state: GameState, rng: Rng, streakBase: number): GameState {
  const color = state.order[state.turnIndex];
  const [d1, d2] = rollDice(rng);
  const isDouble = d1 === d2;
  const newStreak = isDouble ? streakBase + 1 : 0;

  let s = cloneState(state);
  s.lastRoll = [d1, d2];
  s.lastBlockadeBreakTo = null; // only relevant within the roll it was set for
  s = appendLog(s, `${color} rolled [${d1}, ${d2}].`);

  if (isDouble && newStreak >= 3) {
    const idx = findMostAdvancedPawn(s, color);
    if (idx !== -1) s.players[color].pawns[idx] = YARD;
    s = appendLog(
      s,
      idx !== -1
        ? `${color} rolled three doubles in a row — their most advanced pawn on the ring is sent back to the yard.`
        : `${color} rolled three doubles in a row — no pawn on the ring, so nothing is sent back.`,
    );
    s.doubleStreak = 0;
    s.bonusMoves = [];
    s.diceQueue = [];
    // Turn advancement is left to the normal "not continuing" path below
    // (doubleStreak is 0 here), so the next player isn't skipped.
    return s;
  }

  s.doubleStreak = newStreak;
  s.diceQueue = [d1, d2];
  return s;
}

/** Rolls for whoever is first in `order` — the very first roll of a new game. */
export function rollForGameStart(state: GameState, rng: Rng): GameState {
  return performRoll(state, rng, 0);
}

export function startGame(state: GameState, rng: Rng): GameState {
  return settleUntilActionable(rollForGameStart(state, rng), rng);
}

/** Advances state to the point of needing a fresh roll — the current player
 *  continuing a double streak, or the next player in turn order — WITHOUT
 *  drawing it. Pure/deterministic: the only thing that separates this from
 *  actually rolling is the `rng` call itself. */
function prepareNextRoll(state: GameState): { state: GameState; streakBase: number } {
  if (state.doubleStreak > 0) return { state, streakBase: state.doubleStreak };
  const s = cloneState(state);
  s.turnIndex = (s.turnIndex + 1) % s.order.length;
  s.doubleStreak = 0;
  s.bonusMoves = [];
  return { state: s, streakBase: 0 };
}

/** One step of "settle toward an actionable state": forfeits a dice queue or
 *  bonus move with no legal use, or rolls for the next player / a double-chain
 *  continuation. `done` means the returned state is actionable (or the game is
 *  over) and settling should stop. */
function settleStep(state: GameState, rng: Rng): { state: GameState; done: boolean } {
  if (state.winner) return { state, done: true };
  const color = state.order[state.turnIndex];

  if (state.bonusMoves.length > 0) {
    if (hasAnyLegalMove(state, color, [state.bonusMoves[0]])) return { state, done: true };
    const forfeited = state.bonusMoves[0];
    const next = appendLog(
      { ...cloneState(state), bonusMoves: state.bonusMoves.slice(1) },
      `${color} has no legal way to use the +${forfeited} bonus move — forfeited.`,
    );
    return { state: next, done: false };
  }

  if (state.diceQueue.length > 0) {
    if (hasAnyLegalMove(state, color, state.diceQueue)) return { state, done: true };
    // The roll itself was already logged by performRoll — just note the forfeit.
    const next = appendLog({ ...cloneState(state), diceQueue: [] }, `${color} has no legal move — turn passes.`);
    return { state: next, done: false };
  }

  const prepped = prepareNextRoll(state);
  const next = performRoll(prepped.state, rng, prepped.streakBase);
  // Check right away whether the fresh roll is usable, instead of deferring to
  // the next call — otherwise a workable roll produces a redundant extra step
  // that's identical to this one (same state, re-confirmed as done next time).
  const nextColor = next.order[next.turnIndex];
  const done = next.diceQueue.length > 0 && hasAnyLegalMove(next, nextColor, next.diceQueue);
  return { state: next, done };
}

/** Like settleStep, but drains every deterministic forfeit in one go and
 *  stops the instant a fresh dice roll would be needed, returning that
 *  pre-roll state and streak base instead of drawing it. Everything up to
 *  the point this returns `needsRoll: true` is a pure function of the input
 *  state — no `rng` involved — which is what lets the AI's tree search share
 *  and reuse statistics across repeated visits to the same node: replaying
 *  the same sequence of choices always reaches the exact same state, right
 *  up until a real dice draw is the only thing left to resolve. */
export function settleUntilActionableOrRoll(
  state: GameState,
): { state: GameState; needsRoll: boolean; streakBase: number } {
  let s = state;
  while (true) {
    if (s.winner) return { state: s, needsRoll: false, streakBase: 0 };
    const color = s.order[s.turnIndex];

    if (s.bonusMoves.length > 0) {
      if (hasAnyLegalMove(s, color, [s.bonusMoves[0]])) return { state: s, needsRoll: false, streakBase: 0 };
      const forfeited = s.bonusMoves[0];
      s = appendLog(
        { ...cloneState(s), bonusMoves: s.bonusMoves.slice(1) },
        `${color} has no legal way to use the +${forfeited} bonus move — forfeited.`,
      );
      continue;
    }

    if (s.diceQueue.length > 0) {
      if (hasAnyLegalMove(s, color, s.diceQueue)) return { state: s, needsRoll: false, streakBase: 0 };
      s = appendLog({ ...cloneState(s), diceQueue: [] }, `${color} has no legal move — turn passes.`);
      continue;
    }

    const prepped = prepareNextRoll(s);
    return { state: prepped.state, needsRoll: true, streakBase: prepped.streakBase };
  }
}

/** Drains forced no-op impulses (forfeited dice, forfeited bonus moves, forfeited
 *  turns) until the current player has an actual decision to make, or the game
 *  is over. Pending bonus moves always take priority over leftover dice. */
export function settleUntilActionable(state: GameState, rng: Rng): GameState {
  let s = state;
  while (true) {
    const step = settleStep(s, rng);
    s = step.state;
    if (step.done) return s;
  }
}

/** Same resolution as settleUntilActionable, but yields every intermediate
 *  state along the way (including the final one) instead of only the result.
 *  Lets a UI animate through forfeited turns one at a time instead of jumping
 *  straight to wherever the chain happens to land. Purely a presentation-layer
 *  tool — nothing else in the engine or AI uses this. */
export function* settleSteps(state: GameState, rng: Rng): Generator<GameState> {
  let s = state;
  while (true) {
    const step = settleStep(s, rng);
    s = step.state;
    yield s;
    if (step.done) return;
  }
}

/** Applies a chosen placement's bookkeeping (consuming the die or bonus move,
 *  queueing new bonus moves, logging captures/home) WITHOUT settling toward
 *  the next actionable state. Exposed so a UI can show the move itself
 *  immediately, then animate the settling separately via settleSteps. */
export function applyPlacementBookkeeping(state: GameState, placement: Placement): GameState {
  const wasBonusMove = state.bonusMoves.length > 0;
  const rollWasDouble = state.lastRoll.length === 2 && state.lastRoll[0] === state.lastRoll[1];
  // Checked against the pre-move state, before the pawn actually leaves its
  // blockade square — see getMoveOptions' use of lastBlockadeBreakTo.
  const brokeBlockadeThisDouble =
    !wasBonusMove && rollWasDouble && isPawnInBlockade(state, placement.pawn.color, placement.pawn.index);

  let s = applyPlacement(state, placement);
  s = { ...s, lastBlockadeBreakTo: brokeBlockadeThisDouble ? placement.to : null };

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

  if (placement.captures.length > 0) {
    s = appendLog(
      s,
      `${placement.pawn.color} sent ${placement.captures.map((c) => c.color).join(' & ')} back to the yard! (+${CAPTURE_BONUS_PIPS} bonus move)`,
    );
  }
  if (placement.reachesHome) {
    s = appendLog(s, `${placement.pawn.color} got a pawn all the way home! (+${HOME_BONUS_PIPS} bonus move)`);
  }
  return s;
}

/** Apply a chosen placement, then auto-resolve dice/bonus-move bookkeeping and
 *  settle all the way to the next real decision in one synchronous step. */
export function applyTurnPlacement(state: GameState, placement: Placement, rng: Rng): GameState {
  const s = applyPlacementBookkeeping(state, placement);
  if (s.winner) return s;
  return settleUntilActionable(s, rng);
}

/** All distinct ways the current player could use their next move this impulse.
 *  If a bonus move (20 for a capture, 10 for reaching home) is pending, it must
 *  be used before any leftover die from the current roll. Each die is always
 *  played on its own — the only place the two dice combine is the standard
 *  exception of using their sum to exit a pawn from the yard when it totals 5
 *  but neither die does individually (e.g. [4, 1]). Getting a pawn out of the
 *  yard is itself a forcing move: whenever it's possible this impulse (via
 *  either route), it's the only thing on offer — overriding any other way the
 *  roll could otherwise be used. Failing that, rolling a double forces moving
 *  a pawn out of one of the player's own blockades (if they have one) with
 *  the FIRST die — with more than one blockade, any of them may be broken —
 *  but not the second: that die is free, except it may not be used to move
 *  the blockade's other pawn back onto the escaping pawn's new square,
 *  immediately reforming the same blockade a few squares on, unless that's
 *  the only legal move left for it. */
export function getMoveOptions(state: GameState): Placement[] {
  const color = state.order[state.turnIndex];

  if (state.bonusMoves.length > 0) {
    return legalPlacements(state, color, state.bonusMoves[0]);
  }

  const exits: Placement[] = [];
  const seenDice = new Set<number>();
  for (const d of state.diceQueue) {
    if (seenDice.has(d)) continue;
    seenDice.add(d);
    for (const p of legalPlacements(state, color, d)) {
      if (p.leavesYard) exits.push(p);
    }
  }
  if (state.diceQueue.length === 2) {
    const [a, b] = state.diceQueue;
    if (a + b === EXIT_ROLL) {
      for (const p of legalPlacements(state, color, EXIT_ROLL)) {
        if (p.leavesYard) exits.push({ ...p, isSumMove: true });
      }
    }
  }
  if (exits.length > 0) return exits;

  const seen = new Set<number>();
  const options: Placement[] = [];
  for (const d of state.diceQueue) {
    if (seen.has(d)) continue;
    seen.add(d);
    options.push(...legalPlacements(state, color, d));
  }

  // Only the double's FIRST die forces a blockade break — diceQueue still
  // has both (equal) entries untouched at that point, unlike the second die,
  // where only one is left.
  const isFirstDieOfDouble = state.diceQueue.length === 2 && state.diceQueue[0] === state.diceQueue[1];
  if (isFirstDieOfDouble) {
    const blockadeBreaks = options.filter((p) => isPawnInBlockade(state, color, p.pawn.index));
    if (blockadeBreaks.length > 0) return blockadeBreaks;
  }

  // The second die is otherwise free, but may not immediately reform the
  // blockade the first die just broke, unless nothing else is legal with it.
  if (state.lastBlockadeBreakTo != null) {
    const avoidsReform = options.filter((p) => p.to !== state.lastBlockadeBreakTo);
    if (avoidsReform.length > 0) return avoidsReform;
  }

  return options;
}
