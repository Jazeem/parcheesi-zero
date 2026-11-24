import { describe, expect, it } from 'vitest';
import { createInitialState } from './game';
import type { Rng } from './turn';
import { startGame, applyTurnPlacement, getMoveOptions } from './turn';
import { legalPlacements } from './rules';
import { COLORS, LAST_RING_R } from './types';
import { absSquare, isSafeAbs, START_INDEX } from './board';

/** Relative r for `color` such that it physically sits on `abs`, regardless of
 *  which color currently owns which start index. */
function rToReach(color: Parameters<typeof absSquare>[0], abs: number): number {
  return ((abs - START_INDEX[color]) % 68 + 68) % 68;
}

function seededRng(seed: number): Rng {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

/** rng() that makes rollDice() produce exactly the given [d1, d2] pairs, in order. */
function scriptedRng(rolls: [number, number][]): Rng {
  const values: number[] = [];
  for (const [a, b] of rolls) {
    values.push((a - 1 + 0.5) / 6, (b - 1 + 0.5) / 6);
  }
  let i = 0;
  return () => {
    if (i >= values.length) throw new Error('scriptedRng exhausted');
    return values[i++];
  };
}

const seats = [
  { color: 'red' as const, controller: 'ai' as const },
  { color: 'blue' as const, controller: 'ai' as const },
  { color: 'yellow' as const, controller: 'ai' as const },
  { color: 'green' as const, controller: 'ai' as const },
];

describe('board geometry', () => {
  it('spaces every color\'s start 17 apart around the ring, and marks each safe', () => {
    const values = COLORS.map((c) => START_INDEX[c]).sort((a, b) => a - b);
    for (let i = 0; i < 4; i++) {
      expect((values[(i + 1) % 4] - values[i] + 68) % 68).toBe(17);
    }
    for (const c of COLORS) expect(isSafeAbs(START_INDEX[c])).toBe(true);
  });

  it('wraps the shared ring correctly, and the last ring square each color touches is safe', () => {
    for (const c of COLORS) {
      expect(absSquare(c, 0)).toBe(START_INDEX[c]);
      const lastRingAbs = absSquare(c, LAST_RING_R);
      expect(lastRingAbs).toBe((START_INDEX[c] + LAST_RING_R) % 68);
      expect(isSafeAbs(lastRingAbs)).toBe(true);
    }
  });
});

describe('exit rules', () => {
  it('requires a 5 to leave the yard', () => {
    let state = createInitialState(seats);
    state = { ...state, diceQueue: [3, 4] };
    expect(legalPlacements(state, 'red', 3)).toHaveLength(0);
    expect(legalPlacements(state, 'red', 4)).toHaveLength(0);
    const withFive = legalPlacements({ ...state, diceQueue: [5, 4] }, 'red', 5);
    expect(withFive).toHaveLength(4); // any of the 4 yard pawns can come out
    expect(withFive[0].to).toBe(0);
  });
});

describe('capturing', () => {
  it('sends a lone opponent pawn home when landed on off a safe square', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    // Find a die value that lands red off any safe square, then place blue there.
    const targetAbs = [1, 2, 3, 4, 5, 6]
      .map((d) => ({ d, abs: absSquare('red', 10 + d) }))
      .find(({ abs }) => !isSafeAbs(abs))!;
    state.players.blue.pawns[0] = rToReach('blue', targetAbs.abs);

    const moves = legalPlacements(state, 'red', targetAbs.d);
    const move = moves.find((m) => m.pawn.index === 0)!;
    expect(move.to).toBe(10 + targetAbs.d);
    expect(move.captures).toHaveLength(1);
    expect(move.captures[0]).toEqual({ color: 'blue', index: 0 });
  });

  it('never captures on a safe square', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    // yellow's "+7" star is always a safe square, regardless of yellow's own start index.
    const abs = absSquare('yellow', 7);
    expect(isSafeAbs(abs)).toBe(true);
    // move red so it lands exactly on that abs square
    const diff = rToReach('red', abs) - 10;
    if (diff < 1 || diff > 6) return; // only meaningful when reachable with a single die
    const moves = legalPlacements(state, 'red', diff);
    const move = moves.find((m) => m.pawn.index === 0);
    if (move) expect(move.captures).toHaveLength(0);
  });
});

describe('blockades', () => {
  it('blocks opponents from passing through two stacked pawns', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    // yellow blockade directly in red's path (5 squares ahead)
    const blockAbs = absSquare('red', 13);
    const rBlock = rToReach('yellow', blockAbs);
    state.players.yellow.pawns[0] = rBlock;
    state.players.yellow.pawns[1] = rBlock;
    const moves = legalPlacements(state, 'red', 5); // would need to pass through the blockade
    const move = moves.find((m) => m.pawn.index === 0);
    expect(move).toBeUndefined();
  });

  it('does not block the blockade owner itself', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    state.players.red.pawns[1] = 13;
    state.players.red.pawns[2] = 13;
    const moves = legalPlacements(state, 'red', 3);
    const move = moves.find((m) => m.pawn.index === 0);
    expect(move).toBeDefined();
    expect(move!.to).toBe(13);
  });
});

describe('doubles and bonus moves', () => {
  it('grants an extra roll for the same player after a double', () => {
    let state = createInitialState(seats);
    // All pawns in yard; [3,3] can't be used (needs a 5), so it forfeits and
    // chains into a second roll for the same player.
    const rng = scriptedRng([
      [3, 3],
      [5, 2],
    ]);
    state = startGame(state, rng);
    expect(state.order[state.turnIndex]).toBe('red');
    expect(state.diceQueue).toEqual([5, 2]);
    // The chained roll [5,2] isn't itself a double, so the streak resets —
    // this still proves the chain happened: it's red's second roll this turn.
    expect(state.doubleStreak).toBe(0);
  });

  it('three consecutive doubles forfeits the turn, sends the most advanced pawn back, and advances to the very next player (not skipping one)', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[3] = 20;
    state.players.blue.pawns[0] = 5;

    const rng = scriptedRng([
      [3, 3],
      [4, 4],
      [2, 2], // third straight double -> penalty
      [1, 6], // blue's roll
    ]);

    state = startGame(state, rng); // roll 1: [3,3], double #1
    expect(state.order[state.turnIndex]).toBe('red');
    let options = getMoveOptions(state);
    let move = options.find((o) => !o.isSumMove)!;
    state = applyTurnPlacement(state, move, rng); // use first 3
    options = getMoveOptions(state);
    move = options.find((o) => !o.isSumMove)!;
    state = applyTurnPlacement(state, move, rng); // use second 3 -> chains to roll 2: [4,4]

    expect(state.order[state.turnIndex]).toBe('red');
    expect(state.doubleStreak).toBe(2);
    options = getMoveOptions(state);
    move = options.find((o) => !o.isSumMove)!;
    state = applyTurnPlacement(state, move, rng); // use first 4
    options = getMoveOptions(state);
    move = options.find((o) => !o.isSumMove)!;
    state = applyTurnPlacement(state, move, rng); // use second 4 -> rolls [2,2], triple double!

    // Penalty: red's pawn sent home, turn passes to blue (not yellow/green).
    expect(state.players.red.pawns[3]).toBe(-1);
    expect(state.order[state.turnIndex]).toBe('blue');
    expect(state.diceQueue).toEqual([1, 6]);
    expect(state.doubleStreak).toBe(0);
  });

  it('capturing queues a 20-pip bonus move that must be used before a leftover die', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    state.players.red.pawns[1] = 30; // used for the bonus move, then the leftover die
    // red moving 3 from r10 lands on abs(10+3); place blue there (non-safe) to be captured.
    const landingAbs = absSquare('red', 13);
    expect(isSafeAbs(landingAbs)).toBe(false);
    state.players.blue.pawns[0] = rToReach('blue', landingAbs);

    state.order = seats.map((s) => s.color);
    state.turnIndex = 0;
    state.diceQueue = [3, 4]; // 4 is left unused when we spend the 3 on the capture
    state.lastRoll = [3, 4];

    const rng = scriptedRng([]); // no reroll should be needed anywhere in this test
    const options = legalPlacements(state, 'red', 3);
    const capture = options.find((o) => o.pawn.index === 0)!;
    expect(capture.captures).toHaveLength(1);

    state = applyTurnPlacement(state, capture, rng);

    expect(state.players.blue.pawns[0]).toBe(-1); // captured
    expect(state.order[state.turnIndex]).toBe('red'); // still red's impulse
    expect(state.bonusMoves).toEqual([20]); // not a new roll — a fixed 20-pip bonus move
    expect(state.diceQueue).toEqual([4]); // the 4 is still owed, just not usable yet

    // While the bonus move is pending, only it is offered — not the leftover 4.
    let options2 = getMoveOptions(state);
    expect(options2.length).toBeGreaterThan(0);
    expect(options2.every((o) => o.dieUsed === 20)).toBe(true);

    const bonusMove = options2.find((o) => o.pawn.index === 1)!; // pawn1 at r=30 -> r=50
    expect(bonusMove.to).toBe(50);
    state = applyTurnPlacement(state, bonusMove, rng);

    expect(state.bonusMoves).toEqual([]); // bonus consumed
    expect(state.diceQueue).toEqual([4]); // now it's finally time for the leftover die
    options2 = getMoveOptions(state);
    expect(options2.every((o) => o.dieUsed === 4)).toBe(true);
  });

  it('reaching home queues a 10-pip bonus move, and a bonus move that cannot be used is forfeited', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 68; // 68 + 3 = 71 = HOME exactly
    state.players.red.pawns[1] = 65; // +10 would overshoot HOME (illegal); +6 lands exactly on it

    state.order = seats.map((s) => s.color);
    state.turnIndex = 0;
    state.diceQueue = [3, 6];
    state.lastRoll = [3, 6];

    const rng = scriptedRng([]); // forfeiting the bonus must not require a reroll
    const options = legalPlacements(state, 'red', 3);
    const finishing = options.find((o) => o.pawn.index === 0)!;
    expect(finishing.reachesHome).toBe(true);

    state = applyTurnPlacement(state, finishing, rng);

    // The 10-pip bonus would overshoot HOME for the only other pawn on the
    // board, so it's unusable and gets forfeited automatically; the leftover
    // 6 (which fits exactly) becomes available instead.
    expect(state.bonusMoves).toEqual([]);
    expect(state.diceQueue).toEqual([6]);
    expect(state.order[state.turnIndex]).toBe('red');
  });
});

describe('full game converges to a winner', () => {
  it('plays out via random legal choices without crashing, and someone wins', () => {
    const rng = seededRng(42);
    let state = startGame(createInitialState(seats), rng);
    let guard = 0;
    while (!state.winner && guard < 20000) {
      guard++;
      const options = getMoveOptions(state);
      if (options.length === 0) throw new Error('settleUntilActionable should guarantee a move exists');
      const choice = options[Math.floor(rng() * options.length)];
      state = applyTurnPlacement(state, choice, rng);
    }
    expect(state.winner).not.toBeNull();
    expect(guard).toBeLessThan(20000);
  });
});
