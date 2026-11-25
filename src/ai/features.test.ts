import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { encodeState, FEATURE_COUNT } from './features';

const seats = [
  { color: 'red' as const, controller: 'ai' as const },
  { color: 'blue' as const, controller: 'ai' as const },
  { color: 'yellow' as const, controller: 'ai' as const },
  { color: 'green' as const, controller: 'ai' as const },
];

// Layout per pawn (see encodePawn in features.ts): [inYard, onRing,
// inHomeColumn, finished, regionProgress, perspectiveAbs, blockade, safe].
const PAWN_FEATURES = 8;

function pawnSlice(features: number[], playerSlot: number, pawnIndex: number): number[] {
  const start = (playerSlot * 4 + pawnIndex) * PAWN_FEATURES;
  return features.slice(start, start + PAWN_FEATURES);
}

describe('encodeState', () => {
  it('produces exactly FEATURE_COUNT numbers', () => {
    const state = createInitialState(seats);
    expect(encodeState(state, 'red').length).toBe(FEATURE_COUNT);
    expect(FEATURE_COUNT).toBe(4 * 4 * 8 + 4 + 1);
  });

  it('flags a yard pawn (r = -1) correctly and zeroes the ring-only features', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [-1, -1, -1, -1];
    const [inYard, onRing, inHomeColumn, finished, regionProgress, perspectiveAbs, blockade, safe] = pawnSlice(
      encodeState(state, 'red'),
      0,
      0,
    );
    expect(inYard).toBe(1);
    expect(onRing).toBe(0);
    expect(inHomeColumn).toBe(0);
    expect(finished).toBe(0);
    expect(regionProgress).toBe(0);
    expect(perspectiveAbs).toBe(0);
    expect(blockade).toBe(0);
    expect(safe).toBe(0);
  });

  it('flags r = 0 (own start square) as on-ring with zero progress and safe', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [0, -1, -1, -1];
    const [inYard, onRing, inHomeColumn, finished, regionProgress, , , safe] = pawnSlice(
      encodeState(state, 'red'),
      0,
      0,
    );
    expect(inYard).toBe(0);
    expect(onRing).toBe(1);
    expect(inHomeColumn).toBe(0);
    expect(finished).toBe(0);
    expect(regionProgress).toBe(0);
    expect(safe).toBe(1);
  });

  it('flags r = 63 (last ring square) as on-ring with progress 1', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [63, -1, -1, -1];
    const [, onRing, inHomeColumn, , regionProgress] = pawnSlice(encodeState(state, 'red'), 0, 0);
    expect(onRing).toBe(1);
    expect(inHomeColumn).toBe(0);
    expect(regionProgress).toBe(1);
  });

  it('flags r = 64 (first home-column square) as in-home-column with zero progress', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [64, -1, -1, -1];
    const [, onRing, inHomeColumn, finished, regionProgress] = pawnSlice(encodeState(state, 'red'), 0, 0);
    expect(onRing).toBe(0);
    expect(inHomeColumn).toBe(1);
    expect(finished).toBe(0);
    expect(regionProgress).toBe(0);
  });

  it('flags r = 70 (last home-column square, one short of finished) as in-home-column with progress 6/7', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [70, -1, -1, -1];
    const [, , inHomeColumn, finished, regionProgress] = pawnSlice(encodeState(state, 'red'), 0, 0);
    expect(inHomeColumn).toBe(1);
    expect(finished).toBe(0);
    expect(regionProgress).toBeCloseTo(6 / 7, 10);
  });

  it('flags r = 71 (home/finished) as finished, with every ring-only feature zeroed', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [71, -1, -1, -1];
    const [inYard, onRing, inHomeColumn, finished, regionProgress, perspectiveAbs, blockade, safe] = pawnSlice(
      encodeState(state, 'red'),
      0,
      0,
    );
    expect(inYard).toBe(0);
    expect(onRing).toBe(0);
    expect(inHomeColumn).toBe(0);
    expect(finished).toBe(1);
    expect(regionProgress).toBe(0);
    expect(perspectiveAbs).toBe(0);
    expect(blockade).toBe(0);
    expect(safe).toBe(0);
  });

  it('gives two different colors sitting on the same physical square the same perspectiveAbs value', () => {
    const state = createInitialState(seats);
    // abs 10 is reachable by both blue (r=10) and red (r=61), and isn't a safe square.
    state.players.blue.pawns = [10, -1, -1, -1];
    state.players.red.pawns = [61, -1, -1, -1];
    const features = encodeState(state, 'yellow');
    // order is [red, blue, yellow, green]; from yellow's perspective, rotated
    // slots are [yellow, green, red, blue] -> blue is slot 3, red is slot 2.
    const [, , , , , perspectiveAbsBlue] = pawnSlice(features, 3, 0);
    const [, , , , , perspectiveAbsRed] = pawnSlice(features, 2, 0);
    expect(perspectiveAbsBlue).toBeCloseTo(perspectiveAbsRed, 10);
  });

  it('flags blockade membership only for a pawn sharing its ring square with another of the same color', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 10, -1, -1];
    const features = encodeState(state, 'red');
    const [, , , , , , blockade0] = pawnSlice(features, 0, 0);
    const [, , , , , , blockade1] = pawnSlice(features, 0, 1);
    expect(blockade0).toBe(1);
    expect(blockade1).toBe(1);
  });

  it('rotates players so perspective is always slot 0, in state.order sequence', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [5, -1, -1, -1];
    state.players.blue.pawns = [6, -1, -1, -1];
    state.players.yellow.pawns = [7, -1, -1, -1];
    state.players.green.pawns = [8, -1, -1, -1];
    // order is [red, blue, yellow, green] (see `seats` above).
    const fromRed = encodeState(state, 'red');
    const fromYellow = encodeState(state, 'yellow');
    // From red: slot0=red(r5), slot1=blue(r6), slot2=yellow(r7), slot3=green(r8).
    expect(pawnSlice(fromRed, 0, 0)[4]).toBeCloseTo(5 / 63, 10);
    expect(pawnSlice(fromRed, 1, 0)[4]).toBeCloseTo(6 / 63, 10);
    expect(pawnSlice(fromRed, 2, 0)[4]).toBeCloseTo(7 / 63, 10);
    expect(pawnSlice(fromRed, 3, 0)[4]).toBeCloseTo(8 / 63, 10);
    // From yellow: slot0=yellow(r7), slot1=green(r8), slot2=red(r5), slot3=blue(r6).
    expect(pawnSlice(fromYellow, 0, 0)[4]).toBeCloseTo(7 / 63, 10);
    expect(pawnSlice(fromYellow, 1, 0)[4]).toBeCloseTo(8 / 63, 10);
    expect(pawnSlice(fromYellow, 2, 0)[4]).toBeCloseTo(5 / 63, 10);
    expect(pawnSlice(fromYellow, 3, 0)[4]).toBeCloseTo(6 / 63, 10);
  });

  it('one-hots exactly the color that moves next: the following color in turn order when doubleStreak is 0', () => {
    const state = createInitialState(seats);
    state.turnIndex = 0; // red's turn
    state.doubleStreak = 0;
    const features = encodeState(state, 'red');
    const nextMoverOneHot = features.slice(4 * 4 * 8, 4 * 4 * 8 + 4);
    // order = [red, blue, yellow, green]; next mover (doubleStreak 0) is blue -> rotated slot 1 from red.
    expect(nextMoverOneHot).toEqual([0, 1, 0, 0]);
  });

  it('one-hots the current mover as next-to-move when doubleStreak > 0 (continuing)', () => {
    const state = createInitialState(seats);
    state.turnIndex = 0; // red's turn
    state.doubleStreak = 1;
    const features = encodeState(state, 'red');
    const nextMoverOneHot = features.slice(4 * 4 * 8, 4 * 4 * 8 + 4);
    // continuing player is red itself -> rotated slot 0 from red's own perspective.
    expect(nextMoverOneHot).toEqual([1, 0, 0, 0]);
    expect(features[features.length - 1]).toBeCloseTo(0.5, 10); // doubleStreak 1 / 2
  });

  it('does not mutate the input state', () => {
    const state = createInitialState(seats);
    const before = JSON.parse(JSON.stringify(state));
    encodeState(state, 'red');
    expect(JSON.parse(JSON.stringify(state))).toEqual(before);
  });

  it('is deterministic for the same input', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [12, 40, -1, 20];
    expect(encodeState(state, 'red')).toEqual(encodeState(state, 'red'));
  });
});
