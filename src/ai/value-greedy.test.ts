import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { getMoveOptions } from '../engine/turn';
import { makeValueGreedyPolicy } from './value-greedy';
import { valueOf } from './value-net';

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

describe('makeValueGreedyPolicy', () => {
  it('returns a legal placement for a mid-roll decision (pending both dice)', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const policy = makeValueGreedyPolicy(valueOf);
    const chosen = policy(state, options, seededRng(1));
    expect(options).toContainEqual(chosen);
  });

  it('is deterministic given the same rng sequence', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, -1];
    state.diceQueue = [6, 2];
    state.lastRoll = [6, 2];

    const options = getMoveOptions(state);
    const policy = makeValueGreedyPolicy(valueOf);
    const a = policy(state, options, seededRng(7));
    const b = policy(state, options, seededRng(7));
    expect(a).toEqual(b);
  });
});
