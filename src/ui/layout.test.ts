import { describe, expect, it } from 'vitest';
import { RING, HOME_COLUMNS, HOME_CENTER, YARD_SLOTS, GRID, computeStackSlots } from './layout';
import { COLORS, LAST_RING_R, HOME_COLUMN_LENGTH } from '../engine/types';
import { START_INDEX } from '../engine/board';

describe('ring geometry', () => {
  it('has exactly 68 distinct cells', () => {
    expect(RING).toHaveLength(68);
    const keys = new Set(RING.map((c) => `${c.row},${c.col}`));
    expect(keys.size).toBe(68);
  });

  it('every consecutive pair (including wraparound) is orthogonally or diagonally adjacent', () => {
    for (let i = 0; i < RING.length; i++) {
      const a = RING[i];
      const b = RING[(i + 1) % RING.length];
      const dr = Math.abs(a.row - b.row);
      const dc = Math.abs(a.col - b.col);
      expect(dr).toBeLessThanOrEqual(1);
      expect(dc).toBeLessThanOrEqual(1);
      expect(dr + dc).toBeGreaterThan(0);
    }
  });

  it('places each color start at the matching abs index', () => {
    for (const c of COLORS) {
      expect(RING[START_INDEX[c]]).toBeDefined();
    }
    // spacing sanity: starts are 17 apart around the ring, whatever order
    // specific colors currently occupy.
    const values = COLORS.map((c) => START_INDEX[c]).sort((a, b) => a - b);
    for (let i = 0; i < 4; i++) {
      expect((values[(i + 1) % 4] - values[i] + 68) % 68).toBe(17);
    }
  });

  it('stays within the grid bounds', () => {
    for (const c of RING) {
      expect(c.row).toBeGreaterThanOrEqual(0);
      expect(c.row).toBeLessThan(GRID);
      expect(c.col).toBeGreaterThanOrEqual(0);
      expect(c.col).toBeLessThan(GRID);
    }
  });
});

describe('home columns', () => {
  it('each color has HOME_COLUMN_LENGTH distinct cells, none overlapping the ring', () => {
    const ringKeys = new Set(RING.map((c) => `${c.row},${c.col}`));
    for (const c of COLORS) {
      expect(HOME_COLUMNS[c]).toHaveLength(HOME_COLUMN_LENGTH);
      const keys = new Set(HOME_COLUMNS[c].map((x) => `${x.row},${x.col}`));
      expect(keys.size).toBe(HOME_COLUMN_LENGTH);
      for (const cell of HOME_COLUMNS[c]) {
        expect(ringKeys.has(`${cell.row},${cell.col}`)).toBe(false);
      }
    }
  });

  it('first home-column cell is adjacent to the ring cell just before the color turns off', () => {
    for (const c of COLORS) {
      const lastRingAbs = (START_INDEX[c] + LAST_RING_R) % 68;
      const lastRingCell = RING[lastRingAbs];
      const firstHome = HOME_COLUMNS[c][0];
      const dr = Math.abs(lastRingCell.row - firstHome.row);
      const dc = Math.abs(lastRingCell.col - firstHome.col);
      expect(dr).toBeLessThanOrEqual(1);
      expect(dc).toBeLessThanOrEqual(1);
    }
  });

  it('home columns do not overlap each other', () => {
    const all = COLORS.flatMap((c) => HOME_COLUMNS[c].map((x) => `${x.row},${x.col}`));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('yard slots', () => {
  it('each color has 4 distinct slots, none overlapping ring or home columns', () => {
    const ringKeys = new Set(RING.map((c) => `${c.row},${c.col}`));
    const homeKeys = new Set(COLORS.flatMap((c) => HOME_COLUMNS[c]).map((c) => `${c.row},${c.col}`));
    for (const c of COLORS) {
      expect(YARD_SLOTS[c]).toHaveLength(4);
      for (const cell of YARD_SLOTS[c]) {
        expect(ringKeys.has(`${cell.row},${cell.col}`)).toBe(false);
        expect(homeKeys.has(`${cell.row},${cell.col}`)).toBe(false);
      }
    }
  });
});

describe('home center', () => {
  it('is a single shared cell, not on the ring or in any home column', () => {
    const ringKeys = new Set(RING.map((c) => `${c.row},${c.col}`));
    const homeKeys = new Set(COLORS.flatMap((c) => HOME_COLUMNS[c]).map((c) => `${c.row},${c.col}`));
    const key = `${HOME_CENTER.row},${HOME_CENTER.col}`;
    expect(ringKeys.has(key)).toBe(false);
    expect(homeKeys.has(key)).toBe(false);
  });

  it('is adjacent-ish to each color\'s last home-column cell (reachable across the hub)', () => {
    for (const c of COLORS) {
      const last = HOME_COLUMNS[c][HOME_COLUMNS[c].length - 1];
      const dr = Math.abs(last.row - HOME_CENTER.row);
      const dc = Math.abs(last.col - HOME_CENTER.col);
      // One arm-width gap across the hub's decorative triangle is expected.
      expect(dr).toBeLessThanOrEqual(2);
      expect(dc).toBeLessThanOrEqual(2);
    }
  });
});

describe('computeStackSlots (for rendering blockades as distinct pawns)', () => {
  it('assigns distinct slots to pawns sharing a cell, and no slot to a lone pawn', () => {
    const pawns = [
      { color: 'red' as const, index: 0, r: 10 },
      { color: 'red' as const, index: 1, r: 10 }, // same ring square -> a blockade
      { color: 'blue' as const, index: 0, r: 20 }, // alone on its cell
    ];
    const slots = computeStackSlots(pawns);
    expect(slots.get('red:0')).not.toBeUndefined();
    expect(slots.get('red:1')).not.toBeUndefined();
    expect(slots.get('red:0')).not.toBe(slots.get('red:1'));
    expect(slots.has('blue:0')).toBe(false);
  });

  it('gives all 4 pawns of a full stack distinct quadrants', () => {
    const pawns = [0, 1, 2, 3].map((index) => ({ color: 'red' as const, index, r: 0 }));
    const slots = computeStackSlots(pawns);
    const values = pawns.map((p) => slots.get(`${p.color}:${p.index}`));
    expect(new Set(values).size).toBe(4);
  });
});
