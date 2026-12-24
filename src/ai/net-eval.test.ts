import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { mulberry32 } from '../engine/rng';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../engine/turn';
import { COLORS } from '../engine/types';
import { encodeState, FEATURE_COUNT } from './features';
import { createDeepMlp, createMlp, forward } from './mlp';
import { BASE_INPUTS, FULL_INPUTS, makeNetEval } from './net-eval';

describe('makeNetEval', () => {
  it('matches encodeState + forward on random play, with one or two hidden layers', () => {
    expect(BASE_INPUTS).toBe(FEATURE_COUNT);
    const rng = mulberry32(7);
    const nets = [createMlp(FEATURE_COUNT, 16, rng), createDeepMlp(FEATURE_COUNT, 16, 8, rng)];
    const evals = nets.map(makeNetEval);
    let checked = 0;
    for (let g = 0; g < 4; g++) {
      let s = startGame(createInitialState(COLORS.map((color) => ({ color, controller: 'ai' as const }))), rng);
      for (let k = 0; k < 400 && !s.winner; k++) {
        for (const c of COLORS) {
          nets.forEach((n, i) => expect(evals[i](s, c)).toBeCloseTo(forward(n, encodeState(s, c)), 5));
          checked++;
        }
        const options = getMoveOptions(s);
        s = applyPlacementBookkeeping(s, options[Math.floor(rng() * options.length)]);
        if (!s.winner) s = settleUntilActionable(s, rng);
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('rejects a net with an unknown input size', () => {
    expect(() => makeNetEval(createMlp(FULL_INPUTS + 1, 2, mulberry32(1)))).toThrow();
  });
});
