import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../engine/turn';
import { COLORS } from '../engine/types';
import { mulberry32 } from '../engine/rng';
import { expectimaxChoose, LIVE_EXPECTIMAX_CONFIG } from './expectimax';

describe('expectimaxChoose', () => {
  it('always returns one of the legal options and finishes a game', () => {
    const rng = mulberry32(42);
    let s = startGame(createInitialState(COLORS.map((c) => ({ color: c, controller: 'ai' as const }))), rng);
    let guard = 0;
    while (!s.winner && guard++ < 3000) {
      const options = getMoveOptions(s);
      const choice = expectimaxChoose(s, options, LIVE_EXPECTIMAX_CONFIG);
      expect(options).toContain(choice);
      const after = applyPlacementBookkeeping(s, choice);
      s = after.winner ? after : settleUntilActionable(after, rng);
    }
    expect(s.winner).not.toBeNull();
  }, 60000);
});
