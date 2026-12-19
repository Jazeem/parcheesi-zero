import { describe, expect, it } from 'vitest';
import { createInitialState } from './game';
import type { Rng } from './turn';
import { startGame, applyTurnPlacement, applyPlacementBookkeeping, getMoveOptions, rollForGameStart, settleSteps, performRoll } from './turn';
import { legalPlacements, hasAnyLegalMove, EXIT_ROLL } from './rules';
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

describe('turn order', () => {
  it('goes counterclockwise around the board: red -> green -> yellow -> blue', () => {
    // Quadrants: red=bottom-left, green=bottom-right, yellow=top-right,
    // blue=top-left (see layout.ts's YARD_QUADRANT) — this sequence visits
    // them counterclockwise. The production app builds a game's seat order
    // directly from COLORS, so this is also the live turn order.
    expect(COLORS).toEqual(['red', 'green', 'yellow', 'blue']);
  });
});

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

  it('a roll that sums to 5 counts as a legal move even if neither die is a 5', () => {
    // All pawns in the yard; neither 4 nor 1 alone can exit anything, but
    // their sum (5) can — hasAnyLegalMove must agree with legalPlacements(sum)
    // or a perfectly playable roll like this gets wrongly forfeited.
    const state = createInitialState(seats);
    expect(legalPlacements(state, 'red', 4)).toHaveLength(0);
    expect(legalPlacements(state, 'red', 1)).toHaveLength(0);
    expect(legalPlacements(state, 'red', 5)).toHaveLength(4); // the sum, used directly
    expect(hasAnyLegalMove(state, 'red', [4, 1])).toBe(true);

    const rng = scriptedRng([[4, 1]]);
    const started = startGame(state, rng);
    expect(started.order[started.turnIndex]).toBe('red'); // not forfeited to blue
    expect(started.diceQueue).toEqual([4, 1]);
    // The roll itself is always logged, even though it wasn't forfeited.
    expect(started.log).toEqual(['red rolled [4, 1].']);
  });

  it('never offers a combined-dice move for a pawn already on the board — each die is played on its own', () => {
    // A roll of [3,4] sums to 7, which is not the exit value, so getMoveOptions
    // must never offer a "move 7" option — only the individual 3 and 4 — even
    // though legalPlacements(state, 'red', 7) would itself happily compute one
    // if asked directly (it's a generic single-die-value helper with no idea
    // which values are actually reachable from the current dice).
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    state.order = seats.map((s) => s.color);
    state.turnIndex = 0;
    state.diceQueue = [3, 4];
    state.lastRoll = [3, 4];

    const options = getMoveOptions(state);
    expect(options.every((o) => !o.isSumMove)).toBe(true);
    expect(options.map((o) => o.to).sort()).toEqual([13, 14]); // 10+3 and 10+4 only
  });
});

describe('forced yard exit', () => {
  it('forces bringing a pawn out over moving an already-out pawn with the same die', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10; // on the board, could move 5 -> 15
    // pawns[1..3] stay in the yard, so die=5 can also exit one of them.
    state.diceQueue = [5, 3];
    state.lastRoll = [5, 3];

    const options = getMoveOptions(state);
    expect(options.every((o) => o.leavesYard)).toBe(true);
    expect(options.some((o) => o.to === 15)).toBe(false); // moving the board pawn by 5 is off the table
  });

  it('forces bringing a pawn out via the dice sum over using the dice individually on another pawn', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10; // could move 4 -> 14 or 1 -> 11 individually
    state.diceQueue = [4, 1]; // neither die is a 5, but they sum to 5
    state.lastRoll = [4, 1];

    const options = getMoveOptions(state);
    expect(options.every((o) => o.leavesYard && o.isSumMove)).toBe(true);
    expect(options.some((o) => o.to === 14 || o.to === 11)).toBe(false);
  });

  it('does not force anything when no pawn can actually exit (e.g. none left in the yard)', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 20, 30, 40]; // none in the yard
    state.diceQueue = [5, 3];
    state.lastRoll = [5, 3];

    const options = getMoveOptions(state);
    expect(options.some((o) => o.leavesYard)).toBe(false);
    expect(options.length).toBeGreaterThan(0);
  });
});

describe('forced blockade break on doubles', () => {
  it('forces moving a pawn out of the blockade over moving an unrelated pawn', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, 30, -1]; // pawns 0,1 form a blockade at r10; pawn 2 is free
    state.diceQueue = [3, 3];
    state.lastRoll = [3, 3];

    const options = getMoveOptions(state);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((o) => o.pawn.index === 0 || o.pawn.index === 1)).toBe(true);
  });

  it('with two blockades, either one may be broken', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, 30, 30]; // two separate blockades
    state.diceQueue = [4, 4];
    state.lastRoll = [4, 4];

    const options = getMoveOptions(state);
    const indices = new Set(options.map((o) => o.pawn.index));
    expect(indices).toEqual(new Set([0, 1, 2, 3]));
  });

  it('does not force anything on a non-double roll', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, 30, -1];
    state.diceQueue = [3, 4]; // not a double, and no 5 to trigger the (separate) forced yard exit
    state.lastRoll = [3, 4];

    const options = getMoveOptions(state);
    expect(options.some((o) => o.pawn.index === 2)).toBe(true); // the free pawn is still a choice
  });

  it('falls back to normal options when the blockade has no legal move of its own', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, 30, -1]; // blockade at r10, free pawn at r30
    // Blue forms its own blockade 6 squares ahead of red's, directly blocking
    // the only move this double offers the blockade pawns.
    const blockAbs = absSquare('red', 13);
    const rBlock = rToReach('blue', blockAbs);
    state.players.blue.pawns[0] = rBlock;
    state.players.blue.pawns[1] = rBlock;
    state.diceQueue = [6, 6];
    state.lastRoll = [6, 6];

    const options = getMoveOptions(state);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((o) => o.pawn.index === 2)).toBe(true);
  });

  it('does not force breaking a blockade with the second die — only the first is forced', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, 30, -1]; // blockade at r10, free pawn at r30
    state.diceQueue = [3, 3];
    state.lastRoll = [3, 3];

    const firstMove = getMoveOptions(state).find((o) => o.pawn.index === 0)!; // forced: r10 -> r13
    const afterFirst = applyPlacementBookkeeping(state, firstMove);

    const secondOptions = getMoveOptions(afterFirst);
    expect(secondOptions.some((o) => o.pawn.index === 2)).toBe(true); // the free pawn is a choice again
  });

  it('does not let the second die immediately reform the blockade the first die just broke', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, 30, -1]; // blockade at r10, free pawn at r30
    state.diceQueue = [3, 3];
    state.lastRoll = [3, 3];

    const firstMove = getMoveOptions(state).find((o) => o.pawn.index === 0)!; // r10 -> r13
    const afterFirst = applyPlacementBookkeeping(state, firstMove);
    expect(afterFirst.lastBlockadeBreakTo).toBe(13);

    const secondOptions = getMoveOptions(afterFirst);
    // Moving pawn 1 (still at r10) by the same die-3 would land it exactly
    // back on pawn 0's new square (r13), reforming the blockade — forbidden
    // while another legal move (the free pawn, or pawn 0 moving again) exists.
    expect(secondOptions.some((o) => o.to === 13)).toBe(false);
    expect(secondOptions.length).toBeGreaterThan(0);
  });

  it('allows reforming the blockade on the second die when that is the only legal move left', () => {
    let state = createInitialState(seats);
    state.players.red.pawns = [10, 10, -1, -1]; // nothing else can move with a 3
    // Blue forms a blockade 3 squares past where pawn 0 lands, so it can't
    // move again either — leaving the reform as the only legal second move.
    const blockAbs = absSquare('red', 16);
    const rBlock = rToReach('blue', blockAbs);
    state.players.blue.pawns[0] = rBlock;
    state.players.blue.pawns[1] = rBlock;
    state.diceQueue = [3, 3];
    state.lastRoll = [3, 3];

    const firstMove = getMoveOptions(state).find((o) => o.pawn.index === 0)!;
    const afterFirst = applyPlacementBookkeeping(state, firstMove);

    const secondOptions = getMoveOptions(afterFirst);
    expect(secondOptions).toHaveLength(1);
    expect(secondOptions[0].pawn.index).toBe(1);
    expect(secondOptions[0].to).toBe(13); // the only legal move: rejoining pawn 0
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

  it('a safe square already occupied by another color cannot be landed on at all (normal movement, not exiting)', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    // yellow's "+7" star is always a safe square, regardless of yellow's own start index.
    const abs = absSquare('yellow', 7);
    expect(isSafeAbs(abs)).toBe(true);
    const diff = rToReach('red', abs) - 10;
    if (diff < 1 || diff > 6) return; // only meaningful when reachable with a single die
    state.players.yellow.pawns[0] = rToReach('yellow', abs);

    const moves = legalPlacements(state, 'red', diff);
    expect(moves.find((m) => m.pawn.index === 0)).toBeUndefined();
  });

  it('a safe square already occupied by one of the mover\'s own pawns can still be landed on', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    const abs = absSquare('yellow', 7);
    const diff = rToReach('red', abs) - 10;
    if (diff < 1 || diff > 6) return;
    state.players.red.pawns[1] = rToReach('red', abs);

    const moves = legalPlacements(state, 'red', diff);
    const move = moves.find((m) => m.pawn.index === 0);
    expect(move).toBeDefined();
    expect(move!.captures).toHaveLength(0);
  });

  it('exiting the yard onto an opponent parked on the start square still captures them, even though that square is otherwise safe', () => {
    let state = createInitialState(seats);
    // Blue sits alone on red's start square — ordinarily safe, but red is
    // about to exit the yard directly onto it.
    state.players.blue.pawns[0] = rToReach('blue', absSquare('red', 0));

    const moves = legalPlacements(state, 'red', EXIT_ROLL);
    const exit = moves.find((m) => m.leavesYard)!;
    expect(exit.to).toBe(0);
    expect(exit.captures).toEqual([{ color: 'blue', index: 0 }]);
  });

  it('a yard exit is blocked, not a capture, when two opponents form a blockade on the start square', () => {
    let state = createInitialState(seats);
    const startAbs = absSquare('red', 0);
    state.players.blue.pawns[0] = rToReach('blue', startAbs);
    state.players.blue.pawns[1] = rToReach('blue', startAbs);

    const moves = legalPlacements(state, 'red', EXIT_ROLL);
    expect(moves.find((m) => m.leavesYard)).toBeUndefined();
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

  it('blocks even the blockade owner itself from passing through it', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    state.players.red.pawns[1] = 13;
    state.players.red.pawns[2] = 13;
    const moves = legalPlacements(state, 'red', 4); // would need to pass through its own blockade at r13
    const move = moves.find((m) => m.pawn.index === 0);
    expect(move).toBeUndefined();
  });

  it('a square caps out at 2 pawns — not even a third of the same color may land on it', () => {
    let state = createInitialState(seats);
    state.players.red.pawns[0] = 10;
    state.players.red.pawns[1] = 13;
    state.players.red.pawns[2] = 13;
    const moves = legalPlacements(state, 'red', 3); // would land exactly on the existing pair
    const move = moves.find((m) => m.pawn.index === 0);
    expect(move).toBeUndefined();
  });

  it('a private home-column square has no cap — a third and fourth pawn may join', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [62, 67, 67, 67];
    const move = legalPlacements(state, 'red', 5).find((m) => m.pawn.index === 0); // 62 -> 67
    expect(move).toBeDefined();
    expect(move!.formsBlockade).toBe(false);
  });

  it('a third same-color pawn cannot exit the yard onto a square already holding a pair', () => {
    let state = createInitialState(seats);
    const startAbs = absSquare('red', 0);
    state.players.red.pawns[1] = rToReach('red', startAbs);
    state.players.red.pawns[2] = rToReach('red', startAbs);

    const moves = legalPlacements(state, 'red', EXIT_ROLL);
    expect(moves.find((m) => m.leavesYard)).toBeUndefined();
  });
});

describe('starting a new game', () => {
  it('red always gets the first roll, and a genuinely unusable first roll forfeits to the next player normally', () => {
    const state = createInitialState(seats);
    // Red's roll ([2,4]: not a double, no 5, sum isn't 5 either, all pawns in
    // the yard) has no legal move at all, so it should forfeit to blue —
    // exactly like any other turn — not keep re-rolling for red.
    const rng = scriptedRng([
      [2, 4],
      [5, 3],
    ]);
    const started = startGame(state, rng);
    expect(started.order[started.turnIndex]).toBe('blue');
    expect(started.diceQueue).toEqual([5, 3]);
    // The forfeit is visible in the log, not silent.
    expect(started.log.some((entry) => entry.includes('red') && entry.includes('no legal move'))).toBe(true);
  });

  it('a double with no legal move still grants red another roll before forfeiting to the next player', () => {
    const state = createInitialState(seats);
    // [2,2] is unusable (needs a 5 to exit the yard) but is itself a double,
    // so the "doubles grant another roll" rule applies even though the
    // double couldn't be used — red rolls again rather than forfeiting.
    const rng = scriptedRng([
      [2, 2],
      [5, 3],
    ]);
    const started = startGame(state, rng);
    expect(started.order[started.turnIndex]).toBe('red');
    expect(started.diceQueue).toEqual([5, 3]);
  });
});

describe('settleSteps (stepwise settling, for UI animation)', () => {
  it('yields one intermediate step per forfeit, then the same final state as startGame', () => {
    // Two scripts with identical values: one consumed straight through by
    // startGame, one split across rollForGameStart + settleSteps using the
    // SAME rng instance across both calls (so it consumes the same sequence).
    const expected = startGame(createInitialState(seats), scriptedRng([[2, 4], [5, 3]]));

    const rng = scriptedRng([[2, 4], [5, 3]]);
    const rolled = rollForGameStart(createInitialState(seats), rng);
    const steps = [...settleSteps(rolled, rng)];

    // One forfeit (red's [2,4]) means exactly one intermediate step plus the final one.
    expect(steps).toHaveLength(2);
    expect(steps[0].order[steps[0].turnIndex]).toBe('red');
    expect(steps[0].diceQueue).toEqual([]); // forfeited already
    expect(steps[0].log.length).toBeGreaterThan(rolled.log.length); // the forfeit was logged

    const final = steps[steps.length - 1];
    expect(final).toEqual(expected);
  });

  it('yields exactly one step (the final one) when nothing needs to be forfeited', () => {
    const state = createInitialState(seats);
    // [5,3]: red has an immediate legal move (exit via the 5) — no forfeiting at all.
    const rolled = rollForGameStart(state, scriptedRng([[5, 3]]));
    const steps = [...settleSteps(rolled, scriptedRng([]))];
    expect(steps).toHaveLength(1);
    expect(steps[0]).toEqual(rolled);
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

describe('log', () => {
  it('caps the displayed log at 80 entries but keeps counting the true total in logSeq', () => {
    // A real game easily produces more than 80 log-worthy events (a roll
    // every impulse, plus forfeits/captures/home), so this exercises the cap
    // that keeps the AI's cloning cost bounded during search.
    const rng = seededRng(7);
    let state = startGame(createInitialState(seats), rng);
    let guard = 0;
    while (state.logSeq <= 80 && guard < 5000) {
      guard++;
      const options = getMoveOptions(state);
      const choice = options[Math.floor(rng() * options.length)];
      state = applyTurnPlacement(state, choice, rng);
    }
    expect(state.logSeq).toBeGreaterThan(80);
    expect(state.log.length).toBeLessThanOrEqual(80);
  });
});

describe('three doubles penalty', () => {
  function stateWith(pawns: [number, number, number, number]) {
    const s = createInitialState(COLORS.map((c) => ({ color: c, controller: 'ai' as const })));
    s.players.red.pawns = pawns;
    return s;
  }

  it('sends back the most advanced pawn on the ring, not one in the home column', () => {
    const after = performRoll(stateWith([66, 40, 10, -1]), scriptedRng([[3, 3]]), 2);
    expect(after.players.red.pawns).toEqual([66, -1, 10, -1]);
  });

  it('sends nothing back when every pawn is in the home column, yard or home', () => {
    const after = performRoll(stateWith([66, 70, 71, -1]), scriptedRng([[3, 3]]), 2);
    expect(after.players.red.pawns).toEqual([66, 70, 71, -1]);
    expect(after.diceQueue).toEqual([]);
    expect(after.log.at(-1)).toMatch(/nothing is sent back/);
  });
});
