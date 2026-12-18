// Turn order follows this array's order (see app.ts's seats/order construction),
// and goes counterclockwise around the board: red (bottom-left) -> green
// (bottom-right) -> yellow (top-right) -> blue (top-left) -> red.
export const COLORS = ['red', 'green', 'yellow', 'blue'] as const;
export type Color = (typeof COLORS)[number];

/** Pawn progress value.
 *  -1          => sitting in the yard (not yet entered)
 *  0 .. 63     => position on the shared 64-square arc, relative to this
 *                 color's own start square (0 = standing on start square)
 *  64 .. 70    => the 7 squares of this color's private home column
 *  71          => home (finished) — the single square shared by every color
 */
export type Pawn = number;

/** 'ai' is the live bot (src/ai/expectimax.ts, run in a web worker). */
export type Controller = 'human' | 'ai';

export interface PlayerState {
  color: Color;
  controller: Controller;
  pawns: [Pawn, Pawn, Pawn, Pawn];
}

export interface GameState {
  players: Record<Color, PlayerState>;
  order: Color[];
  turnIndex: number;
  /** Dice values still waiting to be applied this impulse. */
  diceQueue: number[];
  /** Dice as rolled, for display purposes only. */
  lastRoll: number[];
  /** Consecutive doubles rolled by the current player this turn-chain. The
   *  only source of an extra roll — captures/home do NOT grant a new roll. */
  doubleStreak: number;
  /** Pending bonus-pip moves (20 for a capture, 10 for reaching home), each a
   *  single forced move applicable to any one pawn. These must be used, in
   *  order, before any leftover die from the current roll. */
  bonusMoves: number[];
  /** Set right after a double's first die breaks one of the mover's own
   *  blockades, to the `to` the escaping pawn landed on — the second die may
   *  not be used to move the blockade's other pawn back onto this same
   *  square (immediately reforming it), unless that's the only legal move.
   *  Cleared on every new roll and every other kind of move. */
  lastBlockadeBreakTo: number | null;
  winner: Color | null;
  /** Human-readable play-by-play, capped (see engine/turn.ts's LOG_CAP) so the
   *  AI's thousands of simulated rollouts per decision never accumulate an
   *  ever-growing array to copy on every move — the oldest entries silently
   *  drop off once it's full. */
  log: string[];
  /** Total number of entries ever appended to `log`, uncapped — lets a UI
   *  detect that older entries were dropped (log.length stopped growing
   *  while this kept climbing) and track exactly which ones it's already
   *  shown, instead of assuming `log` only ever grows. */
  logSeq: number;
}

export interface PawnRef {
  color: Color;
  index: 0 | 1 | 2 | 3;
}

export interface Placement {
  pawn: PawnRef;
  from: Pawn;
  to: Pawn;
  dieUsed: number;
  /** True if this placement spends both remaining dice as a combined move. */
  isSumMove: boolean;
  captures: PawnRef[];
  formsBlockade: boolean;
  reachesHome: boolean;
  leavesYard: boolean;
}

export const YARD = -1;
export const CAPTURE_BONUS_PIPS = 20;
export const HOME_BONUS_PIPS = 10;
export const FULL_TRACK = 68; // total squares around the shared ring
/** How many of those 68 squares a color's own pawn actually walks (r=0..TRACK_ARC-1)
 *  before turning into its home column: it skips the 4 squares right before it
 *  would otherwise arrive back at its own start. */
export const TRACK_ARC = 64;
export const LAST_RING_R = TRACK_ARC - 1; // 63: the last ring square a pawn touches
export const HOME_ENTRANCE = TRACK_ARC; // 64: first square of the private home column
/** Private lane squares before the shared home square itself (not counting it). */
export const HOME_COLUMN_LENGTH = 7;
export const HOME = HOME_ENTRANCE + HOME_COLUMN_LENGTH; // 71: the shared home square (finished)
