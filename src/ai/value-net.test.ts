import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { valueOf } from './value-net';

const seats = [
  { color: 'red' as const, controller: 'ai' as const },
  { color: 'blue' as const, controller: 'ai' as const },
  { color: 'yellow' as const, controller: 'ai' as const },
  { color: 'green' as const, controller: 'ai' as const },
];

describe('valueOf', () => {
  it('returns a probability in [0, 1] for a typical state', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 40, -1, 60];
    const v = valueOf(state, 'red');
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThanOrEqual(1);
    expect(Number.isNaN(v)).toBe(false);
  });
});
