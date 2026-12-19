import type { Color, GameState, Pawn, PawnRef, Placement } from './types';
import { COLORS, HOME, HOME_ENTRANCE, LAST_RING_R, YARD } from './types';
import { absSquare, isSafeAbs } from './board';

export const EXIT_ROLL = 5;

export function cloneState(state: GameState): GameState {
  const players = {} as GameState['players'];
  for (const c of COLORS) {
    const p = state.players[c];
    players[c] = { ...p, pawns: [...p.pawns] as GameState['players'][Color]['pawns'] };
  }
  return {
    ...state,
    players,
    order: [...state.order],
    diceQueue: [...state.diceQueue],
    bonusMoves: [...state.bonusMoves],
    lastRoll: [...state.lastRoll],
    log: state.log,
  };
}

/** abs squares occupied by a 2+ pawn blockade of any color. Two pawns on one
 *  square physically fill it — nothing can pass through or land on it,
 *  including another pawn of the blockade's own color. */
export function computeBlockades(state: GameState): Set<number> {
  const blocked = new Set<number>();
  for (const c of COLORS) {
    const counts = new Map<number, number>();
    for (const r of state.players[c].pawns) {
      if (r >= 0 && r <= LAST_RING_R) {
        const abs = absSquare(c, r);
        counts.set(abs, (counts.get(abs) ?? 0) + 1);
      }
    }
    for (const [abs, n] of counts) if (n >= 2) blocked.add(abs);
  }
  return blocked;
}

function pathClear(blockades: Set<number>, mover: Color, fromR: number, toR: number): boolean {
  const start = Math.max(fromR + 1, 0);
  const end = Math.min(toR, LAST_RING_R);
  for (let s = start; s <= end; s++) {
    if (blockades.has(absSquare(mover, s))) return false;
  }
  return true;
}

function opponentsAt(state: GameState, mover: Color, abs: number): PawnRef[] {
  const hits: PawnRef[] = [];
  for (const c of COLORS) {
    if (c === mover) continue;
    state.players[c].pawns.forEach((r, i) => {
      if (r >= 0 && r <= LAST_RING_R && absSquare(c, r) === abs) hits.push({ color: c, index: i as 0 | 1 | 2 | 3 });
    });
  }
  return hits;
}

function ownCountAt(state: GameState, color: Color, r: number, excludeIndex: number): number {
  let n = 0;
  state.players[color].pawns.forEach((pr, i) => {
    if (i !== excludeIndex && pr === r) n++;
  });
  return n;
}

/** For each color, how many of its own ring pawns sit on a non-safe square
 *  that at least one opponent pawn could land on with a single die (1-6)
 *  this turn, path permitting — Parcheesi's analog of backgammon's "blot"
 *  exposure. Approximate by design: ignores combined-dice sum moves and the
 *  yard-exit capture exception (a pawn leaving the yard still captures
 *  whatever sits on the mover's own start square, even though that square is
 *  otherwise safe) — both are rare enough next to ordinary single-die
 *  threats that modeling them wasn't worth the complexity. */
export function exposedPawnCounts(state: GameState): Record<Color, number> {
  const blockades = computeBlockades(state);
  const exposed: Record<Color, number> = { red: 0, blue: 0, yellow: 0, green: 0 };

  const countAt = new Map<number, number>();
  const colorAt = new Map<number, Color>();
  for (const c of COLORS) {
    for (const r of state.players[c].pawns) {
      if (r < 0 || r > LAST_RING_R) continue;
      const abs = absSquare(c, r);
      countAt.set(abs, (countAt.get(abs) ?? 0) + 1);
      colorAt.set(abs, c);
    }
  }

  for (const [abs, count] of countAt) {
    if (count >= 2) continue; // blockade — uncapturable, nothing can even land there
    if (isSafeAbs(abs)) continue;
    const color = colorAt.get(abs)!;
    let threatened = false;
    for (const o of COLORS) {
      if (threatened) break;
      if (o === color) continue;
      for (const r of state.players[o].pawns) {
        if (r < 0 || r > LAST_RING_R) continue;
        for (let die = 1; die <= 6; die++) {
          const toR = r + die;
          if (toR > LAST_RING_R) continue;
          if (absSquare(o, toR) !== abs) continue;
          if (pathClear(blockades, o, r, toR)) {
            threatened = true;
            break;
          }
        }
        if (threatened) break;
      }
    }
    if (threatened) exposed[color]++;
  }

  return exposed;
}

/** All legal ways `color` can use a single die value (or a combined sum) this impulse. */
export function legalPlacements(state: GameState, color: Color, die: number): Placement[] {
  const blockades = computeBlockades(state);
  const out: Placement[] = [];
  const pawns = state.players[color].pawns;

  pawns.forEach((r, i) => {
    const pawn: PawnRef = { color, index: i as 0 | 1 | 2 | 3 };

    if (r === YARD) {
      if (die !== EXIT_ROLL) return;
      const toR = 0;
      if (!pathClear(blockades, color, YARD, toR)) return;
      // A blockade already caps out at 2 pawns — no third pawn of the same
      // color may stack on top of it either.
      if (ownCountAt(state, color, toR, i) >= 2) return;
      // The start square is safe from captures for every other kind of move,
      // but a pawn exiting the yard onto an opponent parked there is the one
      // exception — it still captures them.
      const captures = opponentsAt(state, color, absSquare(color, toR));
      out.push({
        pawn,
        from: r,
        to: toR,
        dieUsed: die,
        isSumMove: false,
        captures,
        formsBlockade: ownCountAt(state, color, toR, i) >= 1,
        reachesHome: false,
        leavesYard: true,
      });
      return;
    }

    if (r === HOME) return; // already finished

    const toR = r + die;
    if (toR > HOME) return; // overshoot not allowed
    if (!pathClear(blockades, color, r, toR)) return;
    // A blockade already caps out at 2 pawns — no third pawn of the same
    // color may stack on top of it either. Off the ring there's no cap: any
    // number of a color's pawns may share a private home-column square, and
    // every finished pawn of every color piles up on the shared home square.
    if (toR <= LAST_RING_R && ownCountAt(state, color, toR, i) >= 2) return;

    let captures: PawnRef[] = [];
    if (toR <= LAST_RING_R) {
      const abs = absSquare(color, toR);
      if (isSafeAbs(abs)) {
        // A safe square can only be occupied by one color at a time — the
        // first pawn to land there claims it, and no other color may land on
        // top (landing there can't capture, so there's no other way to clear it).
        if (opponentsAt(state, color, abs).length > 0) return;
      } else {
        captures = opponentsAt(state, color, abs);
      }
    }

    out.push({
      pawn,
      from: r,
      to: toR,
      dieUsed: die,
      isSumMove: false,
      captures,
      formsBlockade: toR <= LAST_RING_R && ownCountAt(state, color, toR, i) >= 1,
      reachesHome: toR === HOME,
      leavesYard: false,
    });
  });

  return out;
}

/** Mutates nothing; returns a new state with the placement applied. */
export function applyPlacement(state: GameState, placement: Placement): GameState {
  const next = cloneState(state);
  next.players[placement.pawn.color].pawns[placement.pawn.index] = placement.to as Pawn;
  for (const cap of placement.captures) {
    next.players[cap.color].pawns[cap.index] = YARD;
  }
  if (next.players[placement.pawn.color].pawns.every((p) => p === HOME)) {
    next.winner = placement.pawn.color;
  }
  return next;
}

/** Whether `color` can legally use any of `dice` this impulse — checking each
 *  individual value, plus (if there are exactly two dice summing to exactly 5)
 *  whether their sum can exit a yard pawn, since getMoveOptions offers that as
 *  a move too. Must stay in lockstep with getMoveOptions, or a roll usable
 *  only via the sum (e.g. [4,1] for a yard exit) would be wrongly forfeited as
 *  having "no legal move". */
export function hasAnyLegalMove(state: GameState, color: Color, dice: number[]): boolean {
  if (dice.some((d) => legalPlacements(state, color, d).length > 0)) return true;
  if (dice.length === 2 && dice[0] + dice[1] === EXIT_ROLL) {
    if (legalPlacements(state, color, EXIT_ROLL).some((p) => p.leavesYard)) return true;
  }
  return false;
}

export function isHomeColumn(r: number): boolean {
  return r >= HOME_ENTRANCE && r < HOME;
}

/** Whether this pawn currently sits on a ring square shared with another of
 *  its own color — i.e. is one half of one of `color`'s own blockades. */
export function isPawnInBlockade(state: GameState, color: Color, index: number): boolean {
  const r = state.players[color].pawns[index];
  if (r < 0 || r > LAST_RING_R) return false;
  return ownCountAt(state, color, r, index) >= 1;
}
