import { describe, expect, it } from 'vitest';
import { diceOptionsFor, captureProbability, ALL_ROLLS } from './dice-odds';

describe('diceOptionsFor', () => {
  it('returns both dice individually plus their sum for a non-double', () => {
    expect(diceOptionsFor(3, 4).sort((a, b) => a - b)).toEqual([3, 4, 7]);
  });

  it('dedupes a double to its single value plus the (doubled) sum', () => {
    expect(diceOptionsFor(5, 5)).toEqual([5, 10]);
  });

  it('includes the sum because the same pawn can be walked there with both dice', () => {
    // [4,1] can't reach distance 5 via either die alone, but the same pawn
    // moving 4 then 1 (two separate, individually legal moves) lands there —
    // this is NOT the removed "combine dice into one hop" mechanic.
    const opts = diceOptionsFor(4, 1);
    expect(opts).toContain(5);
  });
});

describe('captureProbability', () => {
  it('is 0 for a distance unreachable even by walking one pawn with both dice (max 12)', () => {
    expect(captureProbability([13])).toBe(0);
  });

  it('is 0 for no distances at all', () => {
    expect(captureProbability([])).toBe(0);
  });

  it('is nonzero for distance 12 — only reachable via a 6 then another 6 on the same pawn', () => {
    // Exactly one roll ([6,6]) out of 36 reaches distance 12.
    expect(captureProbability([12])).toBeCloseTo(1 / 36, 10);
  });

  it('matches the exact single-die odds: 11/36 for distance 1 (no two-dice sum can be 1)', () => {
    // Rolls where either die shows exactly 1: 2*6 - 1 (the (1,1) double once) = 11.
    // Distance 1 can't also come from a sum (the minimum two-dice sum is 2),
    // so this isolates the single-die case cleanly.
    expect(captureProbability([1])).toBeCloseTo(11 / 36, 10);
  });

  it('is 1 when every die face (1-6) is individually a threatening distance', () => {
    expect(captureProbability([1, 2, 3, 4, 5, 6])).toBe(1);
  });

  it('sanity-checks against a brute-force count over all 36 rolls (one die, the other, or their sum)', () => {
    const distances = [2, 5, 7];
    const reachable = new Set(distances);
    const expected =
      ALL_ROLLS.filter(([a, b]) => reachable.has(a) || reachable.has(b) || reachable.has(a + b)).length / 36;
    expect(captureProbability(distances)).toBeCloseTo(expected, 10);
  });
});
