import type { Color } from '../engine/types';
import { COLORS, HOME, HOME_ENTRANCE } from '../engine/types';
import { absSquare } from '../engine/board';

/** Lane length per arm-half. Ring = 4 * (2*L + 1) squares. */
export const L = 8;
export const GRID = 2 * L + 3; // 19
const HUB_LO = L; // 8

type Cell = { row: number; col: number };

/** Builds the ring clockwise, starting red's arm at the LEFT quadrant corridor.
 *  The real board travels counterclockwise with red's arm at TOP instead, which
 *  is just this same shape reflected across the main diagonal (row<->col swap) —
 *  see buildRing() below. */
function buildRingClockwiseFromLeft(): Cell[] {
  const cells: Cell[] = [];
  let r = L;
  let c = 0;
  const push = (nr: number, nc: number) => {
    r = nr;
    c = nc;
    cells.push({ row: r, col: c });
  };

  cells.push({ row: r, col: c }); // abs 0
  for (let i = 0; i < 7; i++) push(r, c + 1); // LEFT in-lane -> abs 7
  push(r - 1, c + 1); // diagonal kink into TOP arm -> abs 8
  for (let i = 0; i < 7; i++) push(r - 1, c); // TOP out-lane -> abs 15
  push(r, c + 1); // tip -> abs 16
  push(r, c + 1); // TOP in-lane start -> abs 17
  for (let i = 0; i < 7; i++) push(r + 1, c); // TOP in-lane -> abs 24
  push(r + 1, c + 1); // diagonal kink into RIGHT arm -> abs 25
  for (let i = 0; i < 7; i++) push(r, c + 1); // RIGHT out-lane -> abs 32
  push(r + 1, c); // tip -> abs 33
  push(r + 1, c); // RIGHT in-lane start -> abs 34
  for (let i = 0; i < 7; i++) push(r, c - 1); // RIGHT in-lane -> abs 41
  push(r + 1, c - 1); // diagonal kink into BOTTOM arm -> abs 42
  for (let i = 0; i < 7; i++) push(r + 1, c); // BOTTOM out-lane -> abs 49
  push(r, c - 1); // tip -> abs 50
  push(r, c - 1); // BOTTOM in-lane start -> abs 51
  for (let i = 0; i < 7; i++) push(r - 1, c); // BOTTOM in-lane -> abs 58
  push(r - 1, c - 1); // diagonal kink into LEFT arm -> abs 59
  for (let i = 0; i < 7; i++) push(r, c - 1); // LEFT out-lane -> abs 66
  push(r - 1, c); // tip -> abs 67

  return cells;
}

/** Counterclockwise ring with arm starts at abs 0/17/34/51 (which color occupies
 *  which arm is decided entirely by engine/board.ts's START_INDEX, not here).
 *
 *  Each color's start sits 4 cells into its lane rather than at the lane's outer
 *  edge: those 4 cells are the squares that color's own pawn skips right before
 *  it would otherwise arrive back at its own start (TRACK_ARC = 68 - 4 = 64),
 *  reached again only near the very end of its loop. Rotating by 4 after the
 *  transpose places the start there instead of at the tip, matching the
 *  reference board exactly. */
function buildRing(): Cell[] {
  const transposed = buildRingClockwiseFromLeft().map(({ row, col }) => ({ row: col, col: row }));
  return transposed.map((_, abs) => transposed[(abs + 4) % transposed.length]);
}

export const RING: Cell[] = buildRing();

// 7 private cells per color, reaching all the way to the hub's edge (row/col 7
// or 11, right next to where the hub block starts at HUB_LO=8 / ends at
// HUB_LO+2=10). The 8th and final square — "home" — is the single cell shared
// by everyone at the very center of the hub (see HOME_CENTER below).
export const HOME_COLUMNS: Record<Color, Cell[]> = {
  blue: [1, 2, 3, 4, 5, 6, 7].map((row) => ({ row, col: HUB_LO + 1 })), // TOP arm
  red: [1, 2, 3, 4, 5, 6, 7].map((col) => ({ row: HUB_LO + 1, col })), // LEFT arm
  green: [17, 16, 15, 14, 13, 12, 11].map((row) => ({ row, col: HUB_LO + 1 })), // BOTTOM arm
  yellow: [17, 16, 15, 14, 13, 12, 11].map((col) => ({ row: HUB_LO + 1, col })), // RIGHT arm
};

/** The single shared home square, at the dead center of the hub — every
 *  finished pawn of every color ends up on this same cell. */
export const HOME_CENTER: Cell = { row: HUB_LO + 1, col: HUB_LO + 1 };

const YARD_QUADRANT: Record<Color, { r0: number; c0: number }> = {
  blue: { r0: 0, c0: 0 },
  yellow: { r0: 0, c0: L + 3 },
  green: { r0: L + 3, c0: L + 3 },
  red: { r0: L + 3, c0: 0 },
};

const YARD_OFFSETS = [
  { dr: 2, dc: 2 },
  { dr: 2, dc: 5 },
  { dr: 5, dc: 2 },
  { dr: 5, dc: 5 },
];

export const YARD_SLOTS: Record<Color, Cell[]> = Object.fromEntries(
  COLORS.map((c) => {
    const q = YARD_QUADRANT[c];
    return [c, YARD_OFFSETS.map((o) => ({ row: q.r0 + o.dr, col: q.c0 + o.dc }))];
  }),
) as Record<Color, Cell[]>;

export const YARD_BOX: Record<Color, { row: number; col: number; size: number }> = Object.fromEntries(
  COLORS.map((c) => {
    const q = YARD_QUADRANT[c];
    return [c, { row: q.r0, col: q.c0, size: L }];
  }),
) as Record<Color, { row: number; col: number; size: number }>;

/** Cell for a pawn given its color and relative progress r (-1 yard .. HOME). */
export function cellFor(color: Color, r: number, yardIndex: number): Cell {
  if (r < 0) return YARD_SLOTS[color][yardIndex];
  if (r === HOME) return HOME_CENTER;
  if (r >= HOME_ENTRANCE) return HOME_COLUMNS[color][r - HOME_ENTRANCE];
  return RING[absSquare(color, r)];
}

/** For every pawn that lands on the exact same cell as another — most
 *  commonly a same-color blockade sharing a ring square — assigns each one a
 *  distinct quadrant slot (0-3) of that cell, keyed by "color:index", so a
 *  renderer can draw them as visibly separate pawns instead of one fully
 *  overlapping circle. A pawn alone on its cell has no entry — render it at
 *  full size, centered, as usual. Stacks larger than 4 reuse quadrants. */
export function computeStackSlots(pawns: { color: Color; index: number; r: number }[]): Map<string, number> {
  const groups = new Map<string, { color: Color; index: number }[]>();
  for (const p of pawns) {
    const cell = cellFor(p.color, p.r, p.index);
    const key = `${cell.row},${cell.col}`;
    const group = groups.get(key) ?? [];
    group.push({ color: p.color, index: p.index });
    groups.set(key, group);
  }

  const slots = new Map<string, number>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Stable order so a given pawn doesn't jump between quadrants between renders.
    group.sort((a, b) => (a.color + a.index).localeCompare(b.color + b.index));
    group.forEach((p, i) => slots.set(`${p.color}:${p.index}`, i % 4));
  }
  return slots;
}

export type { Cell };
