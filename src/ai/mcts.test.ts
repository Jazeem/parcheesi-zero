import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { getMoveOptions } from '../engine/turn';
import { absSquare, START_INDEX } from '../engine/board';
import { mctsChoose, mctsChooseWithValue, finishRollToCheckpoint, DEFAULT_MCTS_CONFIG, RANDOM_VALUE_MCTS_CONFIG } from './mcts';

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

  it('mctsChooseWithValue returns value: undefined for a forced move, and a finite [0,1] value otherwise', () => {
    const forcedState = createInitialState(seats);
    forcedState.players.red.pawns = [10, -1, -1, -1];
    forcedState.diceQueue = [3];
    const forcedOptions = getMoveOptions(forcedState);
    expect(forcedOptions.length).toBe(1);
    const forcedChoice = mctsChooseWithValue(forcedState, forcedOptions, seededRng(1), FAST_CONFIG);
    expect(forcedChoice.placement).toBe(forcedOptions[0]);
    expect(forcedChoice.value).toBeUndefined();

    const openState = createInitialState(seats);
    openState.players.red.pawns = [10, 20, -1, -1];
    openState.diceQueue = [3];
    const openOptions = getMoveOptions(openState);
    expect(openOptions.length).toBeGreaterThan(1);
    const choice = mctsChooseWithValue(openState, openOptions, seededRng(1), FAST_CONFIG);
    expect(openOptions).toContain(choice.placement);
    expect(choice.value).toBeDefined();
    expect(Number.isFinite(choice.value)).toBe(true);
    expect(choice.value!).toBeGreaterThanOrEqual(0);
    expect(choice.value!).toBeLessThanOrEqual(1);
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
    // move. Both legal continuations from there still reach a SECOND capture
    // (a green pawn at the square red's r52 maps to): bonus-on-pawn1 (r30 ->
    // r50) sets up the leftover die 2 (r50 -> r52); or, if die 2 is played on
    // pawn1 first (r30 -> r32), die 6 then captures yellow from pawn0, and the
    // resulting bonus move lands pawn1 straight on r52 (32 + 20). Either way,
    // the two moves that FAIL to reach the double capture are die 2 on pawn0
    // (moves it off the yellow-capturing square for good) and die 6 on pawn1
    // (burns the only die that reaches yellow on a pawn that doesn't capture).
    // The whole chain is deterministic (no new dice drawn), so a real
    // multi-ply search should reliably avoid those two losing lines.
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
    const losesTheDoubleCapture =
      (chosen.pawn.index === 0 && chosen.dieUsed === 2) || (chosen.pawn.index === 1 && chosen.dieUsed === 6);
    expect(losesTheDoubleCapture).toBe(false);
  });

  it("with leafEval: 'network', still returns a legal placement without drawing a roll at the leaf", () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(3), { ...FAST_CONFIG, leafEval: 'network' });
    expect(options).toContainEqual(chosen);
  });

  it("with leafEval: 'hybrid', still returns a legal placement without drawing a roll at the leaf", () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(3), {
      ...FAST_CONFIG,
      leafEval: 'hybrid',
      hybridLambda: 0.5,
    });
    expect(options).toContainEqual(chosen);
  });

  it("with leafRolloutPolicy: 'random', still returns a legal placement", () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(5), { ...FAST_CONFIG, leafRolloutPolicy: 'random' });
    expect(options).toContainEqual(chosen);
  });

  it("with leafRolloutPolicy: 'network-greedy', still returns a legal placement", () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(5), {
      ...FAST_CONFIG,
      leafRolloutPolicy: 'network-greedy',
      rolloutCapEval: 'network',
    });
    expect(options).toContainEqual(chosen);
  });

  it("with rolloutCapEval: 'network' and an immediate cap-hit, still returns a legal placement", () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const chosen = mctsChoose(state, options, seededRng(13), {
      ...FAST_CONFIG,
      rolloutTurnCap: 1,
      leafRolloutPolicy: 'random',
      rolloutCapEval: 'network',
    });
    expect(options).toContainEqual(chosen);
  });

  it('finishRollToCheckpoint resolves every pending die/bonus move to the dice-independent pre-roll checkpoint', () => {
    // Pending BOTH dice of a non-double roll — the exact mid-roll shape
    // rollout()'s cap can land on, where encodeState's nextMover feature
    // would otherwise be computed from the wrong turnIndex if fed directly
    // to the value net without finishing the roll first.
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const checkpoint = finishRollToCheckpoint(state, 'random', seededRng(11));
    expect(checkpoint.diceQueue.length).toBe(0);
    expect(checkpoint.bonusMoves.length).toBe(0);
  });

  it('RANDOM_VALUE_MCTS_CONFIG keeps DEFAULT_MCTS_CONFIG byte-identical apart from the intended fields', () => {
    const { leafRolloutPolicy, rolloutCapEval, ...rest } = RANDOM_VALUE_MCTS_CONFIG;
    expect(leafRolloutPolicy).toBe('random');
    expect(rolloutCapEval).toBe('network');
    expect(rest).toEqual({
      timeBudgetMs: DEFAULT_MCTS_CONFIG.timeBudgetMs,
      maxIterations: DEFAULT_MCTS_CONFIG.maxIterations,
      rolloutTurnCap: DEFAULT_MCTS_CONFIG.rolloutTurnCap,
      explorationConstant: DEFAULT_MCTS_CONFIG.explorationConstant,
      leafEval: DEFAULT_MCTS_CONFIG.leafEval,
      hybridLambda: DEFAULT_MCTS_CONFIG.hybridLambda,
      valueFn: DEFAULT_MCTS_CONFIG.valueFn,
      rolloutEpsilon: DEFAULT_MCTS_CONFIG.rolloutEpsilon,
    });
  });
});
