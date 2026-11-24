import type { Color } from './types';
import { COLORS, FULL_TRACK, LAST_RING_R, YARD, HOME_ENTRANCE, HOME } from './types';

/** Absolute index (0..67) on the shared ring where each color's journey begins.
 *  Travel runs counterclockwise: blue's arm -> red's arm -> green's arm -> yellow's arm. */
export const START_INDEX: Record<Color, number> = {
  blue: 0,
  red: 17,
  green: 34,
  yellow: 51,
};

/** Safe squares: every color's start, one "star" square 7 ahead of each start, and
 *  the last ring square that color itself touches (LAST_RING_R steps past its own
 *  start) before turning into its home column. No capturing on any of these. */
export const SAFE_SQUARES: Set<number> = new Set(
  COLORS.flatMap((c) => [
    START_INDEX[c],
    (START_INDEX[c] + 7) % FULL_TRACK,
    (START_INDEX[c] + LAST_RING_R) % FULL_TRACK,
  ]),
);

/** Absolute ring position for a pawn with relative progress `r` (only meaningful for 0..LAST_RING_R). */
export function absSquare(color: Color, r: number): number {
  return (START_INDEX[color] + r) % FULL_TRACK;
}

export function isOnSharedRing(r: number): boolean {
  return r >= 0 && r <= LAST_RING_R;
}

export function isOnHomeColumn(r: number): boolean {
  return r >= HOME_ENTRANCE && r < HOME;
}

export function isFinished(r: number): boolean {
  return r === HOME;
}

export function isInYard(r: number): boolean {
  return r === YARD;
}

export function isSafeAbs(abs: number): boolean {
  return SAFE_SQUARES.has(abs);
}
