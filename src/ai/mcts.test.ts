import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { getMoveOptions } from '../engine/turn';
import { absSquare, START_INDEX } from '../engine/board';
import { mctsChoose, DEFAULT_MCTS_CONFIG } from './mcts';

function rToReach(color: Parameters<typeof absSquare>[0], abs: number): number {
  return (((abs - START_INDEX[color]) % 68) + 68) % 68;
}

function seededRng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

const seats = [
  { color: 'red' as const, controller: 'ai' as const },
  { color: 'blue' as const, controller: 'ai' as const },
  { color: 'yellow' as const, controller: 'ai' as const },
  { color: 'green' as const, controller: 'ai' as const },
];

const FAST_CONFIG = { ...DEFAULT_MCTS_CONFIG, timeBudgetMs: 200, maxIterations: 600 };

describe('mctsChoose', () => {
  it('returns the only option without searching when there is just one', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, -1, -1, -1];
    state.diceQueue = [3];
    const options = getMoveOptions(state);
    expect(options.length).toBe(1);
    expect(mctsChoose(state, options, seededRng(1), FAST_CONFIG)).toBe(options[0]);
  });

  it('never permanently forecloses an available capture with its first move', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    // die 6 from pawn0 (r10 -> r16) lands exactly on a blue pawn — a capture.
    state.players.blue.pawns = [rToReach('blue', absSquare('red', 16)), -1, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    // Both dice get played this turn regardless of order, so the capture
    // survives whether pawn0 uses die 6 right away (capturing immediately)
    // or die 2 is spent on pawn1 first (capturing a move later via the
    // leftover die 6) — what must NEVER happen is using die 2 on pawn0
    // (moving it off the capturing square) or die 6 on pawn1 (burning the
    // only die that reaches the capture on some other pawn).
    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(7), DEFAULT_MCTS_CONFIG);
    const losesTheCapture =
      (chosen.pawn.index === 0 && chosen.dieUsed === 2) || (chosen.pawn.index === 1 && chosen.dieUsed === 6);
    expect(losesTheCapture).toBe(false);
  });

  it('searches a full capture-then-bonus-move sequence within one roll, not just the first step', () => {
    // Root: red has two pawns (r10, r30) and a non-double roll of [6, 2].
    // Using die 6 on pawn0 captures a yellow pawn at r16, granting a +20 bonus
    // move. From there, applying that bonus to pawn1 (r30 -> r50) sets up a
    // SECOND capture with the leftover die 2 (r50 -> r52, landing on a green
    // pawn) — but applying the bonus to pawn0 instead (r16 -> r36) does not,
    // since neither pawn is then in range of anything with die 2. The whole
    // chain is deterministic (no new dice drawn), so a real multi-ply search
    // should reliably find the 2-capture line within a single mctsChoose call.
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 30, -1, -1];
    state.players.yellow.pawns = [rToReach('yellow', absSquare('red', 16)), -1, -1, -1];
    state.players.green.pawns = [rToReach('green', absSquare('red', 52)), -1, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(42), {
      ...DEFAULT_MCTS_CONFIG,
      timeBudgetMs: 2000,
      maxIterations: 20000,
    });
    expect(chosen.pawn.index).toBe(0);
    expect(chosen.dieUsed).toBe(6);
    expect(chosen.captures.length).toBe(1);
  });
});
