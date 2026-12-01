import { describe, expect, it } from 'vitest';
import { createInitialState } from '../engine/game';
import { absSquare, START_INDEX } from '../engine/board';
import { encodeState, FEATURE_COUNT } from './features';

const seats = [
  { color: 'red' as const, controller: 'ai' as const },
  { color: 'blue' as const, controller: 'ai' as const },
  { color: 'yellow' as const, controller: 'ai' as const },
  { color: 'green' as const, controller: 'ai' as const },
];

const RING_SQUARES = 68;
const HOME_COLUMN_LENGTH = 7;
const RING_BLOCK = RING_SQUARES * 4;
const HOME_BLOCK = HOME_COLUMN_LENGTH * 4;
const YARD_OFFSET = RING_BLOCK + HOME_BLOCK;
const FINISHED_OFFSET = YARD_OFFSET + 4;
const NEXT_MOVER_OFFSET = FINISHED_OFFSET + 4;

function ringSlot(features: number[], square: number, playerSlot: number): number {
  return features[square * 4 + playerSlot];
}

function homeSlot(features: number[], depth: number, playerSlot: number): number {
  return features[RING_BLOCK + depth * 4 + playerSlot];
}

function occupiedRingSquare(features: number[], playerSlot: number): number {
  for (let sq = 0; sq < RING_SQUARES; sq++) {
    if (ringSlot(features, sq, playerSlot) > 0) return sq;
  }
  return -1;
}

describe('encodeState', () => {
  it('produces exactly FEATURE_COUNT numbers', () => {
    const state = createInitialState(seats);
    expect(encodeState(state, 'red').length).toBe(FEATURE_COUNT);
    expect(FEATURE_COUNT).toBe(68 * 4 + 7 * 4 + 4 + 4 + 4 + 1);
  });

  it('puts a yard pawn only in the yard count, touching no ring/home/finished slot', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [-1, -1, -1, -1];
    const features = encodeState(state, 'red');
    expect(features[YARD_OFFSET + 0]).toBeCloseTo(1, 10); // 4/4
    expect(features[FINISHED_OFFSET + 0]).toBe(0);
    expect(features.slice(0, RING_BLOCK).every((v) => v === 0)).toBe(true);
    expect(features.slice(RING_BLOCK, YARD_OFFSET).every((v) => v === 0)).toBe(true);
  });

  it('places a lone pawn at r=0 (own start) on perspective-relative ring square 0 at half value', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [0, -1, -1, -1];
    const features = encodeState(state, 'red');
    expect(ringSlot(features, 0, 0)).toBeCloseTo(0.5, 10);
    expect(features[YARD_OFFSET + 0]).toBeCloseTo(3 / 4, 10);
  });

  it('places a lone pawn at r=63 (last ring square) on relative square 63', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [63, -1, -1, -1];
    const features = encodeState(state, 'red');
    expect(ringSlot(features, 63, 0)).toBeCloseTo(0.5, 10);
  });

  it('marks a blockade (two own pawns on one ring square) as the full value 1', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [10, 10, -1, -1];
    const features = encodeState(state, 'red');
    expect(ringSlot(features, 10, 0)).toBeCloseTo(1, 10);
  });

  it('gives two different colors sitting on the same physical square the same relative ring slot', () => {
    const state = createInitialState(seats);
    // abs 10 is reachable by both blue (r=10) and red (r=61), and isn't a safe square.
    state.players.blue.pawns = [10, -1, -1, -1];
    state.players.red.pawns = [61, -1, -1, -1];
    const features = encodeState(state, 'yellow');
    // order is [red, blue, yellow, green]; from yellow's perspective, rotated
    // slots are [yellow, green, red, blue] -> blue is slot 3, red is slot 2.
    let blueSquare = -1;
    let redSquare = -1;
    for (let sq = 0; sq < RING_SQUARES; sq++) {
      if (ringSlot(features, sq, 3) > 0) blueSquare = sq;
      if (ringSlot(features, sq, 2) > 0) redSquare = sq;
    }
    expect(blueSquare).toBe(redSquare);
  });

  it('places a pawn at r=64 (first home-column square) at home depth 0, zero ring/finished', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [64, -1, -1, -1];
    const features = encodeState(state, 'red');
    expect(homeSlot(features, 0, 0)).toBeCloseTo(1 / 4, 10);
    expect(features.slice(0, RING_BLOCK).every((v) => v === 0)).toBe(true);
    expect(features[FINISHED_OFFSET + 0]).toBe(0);
  });

  it('places a pawn at r=70 (last home-column square) at home depth 6', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [70, -1, -1, -1];
    const features = encodeState(state, 'red');
    expect(homeSlot(features, 6, 0)).toBeCloseTo(1 / 4, 10);
  });

  it('counts r=71 (home/finished) only in the finished count, touching no ring/home slot', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [71, -1, -1, -1];
    const features = encodeState(state, 'red');
    expect(features[FINISHED_OFFSET + 0]).toBeCloseTo(1 / 4, 10);
    expect(features.slice(0, YARD_OFFSET).every((v) => v === 0)).toBe(true);
  });

  it('rotates players so perspective is always slot 0, in state.order sequence, with perspective-relative squares', () => {
    const state = createInitialState(seats);
    state.players.red.pawns = [5, -1, -1, -1];
    state.players.blue.pawns = [6, -1, -1, -1];
    state.players.yellow.pawns = [7, -1, -1, -1];
    state.players.green.pawns = [8, -1, -1, -1];
    // order is [red, blue, yellow, green] (see `seats` above).
    const fromRed = encodeState(state, 'red');
    const fromYellow = encodeState(state, 'yellow');

    const rel = (color: 'red' | 'blue' | 'yellow' | 'green', r: number, perspective: 'red' | 'yellow') =>
      (absSquare(color, r) - START_INDEX[perspective] + 68) % 68;

    // From red: slot0=red(r5), slot1=blue(r6), slot2=yellow(r7), slot3=green(r8).
    expect(occupiedRingSquare(fromRed, 0)).toBe(rel('red', 5, 'red'));
    expect(occupiedRingSquare(fromRed, 1)).toBe(rel('blue', 6, 'red'));
    expect(occupiedRingSquare(fromRed, 2)).toBe(rel('yellow', 7, 'red'));
    expect(occupiedRingSquare(fromRed, 3)).toBe(rel('green', 8, 'red'));
    // From yellow: slot0=yellow(r7), slot1=green(r8), slot2=red(r5), slot3=blue(r6).
    expect(occupiedRingSquare(fromYellow, 0)).toBe(rel('yellow', 7, 'yellow'));
    expect(occupiedRingSquare(fromYellow, 1)).toBe(rel('green', 8, 'yellow'));
    expect(occupiedRingSquare(fromYellow, 2)).toBe(rel('red', 5, 'yellow'));
    expect(occupiedRingSquare(fromYellow, 3)).toBe(rel('blue', 6, 'yellow'));
  });

  it('one-hots exactly the color that moves next: the following color in turn order when doubleStreak is 0', () => {
    const state = createInitialState(seats);
    state.turnIndex = 0; // red's turn
    state.doubleStreak = 0;
    const features = encodeState(state, 'red');
    const nextMoverOneHot = features.slice(NEXT_MOVER_OFFSET, NEXT_MOVER_OFFSET + 4);
    // order = [red, blue, yellow, green]; next mover (doubleStreak 0) is blue -> rotated slot 1 from red.
    expect(nextMoverOneHot).toEqual([0, 1, 0, 0]);
  });

  it('one-hots the current mover as next-to-move when doubleStreak > 0 (continuing)', () => {
    const state = createInitialState(seats);
    state.turnIndex = 0; // red's turn
    state.doubleStreak = 1;
    const features = encodeState(state, 'red');
    const nextMoverOneHot = features.slice(NEXT_MOVER_OFFSET, NEXT_MOVER_OFFSET + 4);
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
