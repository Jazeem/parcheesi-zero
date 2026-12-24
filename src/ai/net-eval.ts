/**
 * Fast evaluation of a value net straight from a game state.
 *
 * Two input sets, told apart by the net's `inputSize`:
 *  - BASE_INPUTS (326): exactly `encodeState` in features.ts.
 *  - FULL_INPUTS (646): those plus a "blockade on this square" plane per
 *    player and 48 tactical summaries: who really rolls next, each
 *    player's chance of being hit by each opponent and the progress that would
 *    cost, blockades standing in the way, a blocked start, usable dice.
 *
 * Almost all inputs are zero in any position, so only the non-zero ones are
 * visited: weights are stored per input, and each adds its row to the hidden
 * layer. Must stay in step with scripts/native/engine.hpp, which trains the
 * nets (checked by scripts/native/parity.ts).
 */
import type { Color, GameState } from '../engine/types';
import { FULL_TRACK, HOME, HOME_ENTRANCE, LAST_RING_R, YARD } from '../engine/types';
import { SAFE_SQUARES, START_INDEX } from '../engine/board';
import type { Mlp } from './mlp';

export const BASE_INPUTS = 326;
const PLANES = FULL_TRACK * 4;
const EXTRAS = 48;
export const FULL_INPUTS = BASE_INPUTS + PLANES + EXTRAS;

const SAFE = Uint8Array.from({ length: FULL_TRACK }, (_, i) => (SAFE_SQUARES.has(i) ? 1 : 0));

/** Bit masks over the 36 ordered rolls, split into the low and high 18. */
const DIRECT = Array.from({ length: 13 }, () => [0, 0]); // either die shows it
const SUM = Array.from({ length: 13 }, () => [0, 0]); // both dice add up to it
const EXIT = [0, 0]; // lets a pawn out of the yard
for (let a = 1; a <= 6; a++) {
  for (let b = 1; b <= 6; b++) {
    const k = (a - 1) * 6 + b - 1;
    const half = k < 18 ? 0 : 1;
    const bit = 1 << (k % 18);
    DIRECT[a][half] |= bit;
    DIRECT[b][half] |= bit;
    SUM[a + b][half] |= bit;
    if (a === 5 || b === 5 || a + b === 5) EXIT[half] |= bit;
  }
}
function bits(x: number): number {
  let n = 0;
  for (; x; x &= x - 1) n++;
  return n;
}

export type NetEval = (state: GameState, perspective: Color) => number;

export function makeNetEval(net: Mlp): NetEval {
  const inputs = net.inputSize;
  if (inputs !== BASE_INPUTS && inputs !== FULL_INPUTS) throw new Error(`unsupported net input size ${inputs}`);
  const full = inputs === FULL_INPUTS;
  const H = net.hiddenSize;
  const H2 = net.hiddenSize2 ?? 0;
  const w1 = new Float32Array(inputs * H); // [input][hidden]
  for (let h = 0; h < H; h++) for (let i = 0; i < inputs; i++) w1[i * H + h] = net.w1[h][i];
  const b1 = Float32Array.from(net.b1);
  const w2 = Float32Array.from(net.w2);
  const w2b = Float32Array.from((net.w2b ?? []).flat());
  const b2b = Float32Array.from(net.b2b ?? []);

  const z = new Float32Array(H);
  const add = (input: number, x: number) => {
    if (x === 0) return;
    const at = input * H;
    for (let h = 0; h < H; h++) z[h] += x * w1[at + h];
  };

  // Scratch, indexed by seat in turn order.
  const pawns: number[][] = [[], [], [], []];
  const start = [0, 0, 0, 0];
  const blocked = Array.from({ length: 4 }, () => new Uint8Array(LAST_RING_R + 1)); // blockade on this seat's ring step
  const yard = [0, 0, 0, 0];
  const exposed = [0, 0, 0, 0];
  const lossBy = new Float64Array(16);
  const hitBy = new Float64Array(16);
  const worst = [0, 0, 0, 0];

  const abs = (seat: number, r: number) => (start[seat] + r) % FULL_TRACK;
  const pathClear = (seat: number, from: number, to: number) => {
    const blk = blocked[seat];
    for (let r = Math.max(from + 1, 0), end = Math.min(to, LAST_RING_R); r <= end; r++) if (blk[r]) return false;
    return true;
  };
  const others = (seat: number, r: number, except: number) => {
    let n = 0;
    for (let j = 0; j < 4; j++) if (j !== except && pawns[seat][j] === r) n++;
    return n;
  };
  const opponentAt = (seat: number, square: number) => {
    for (let o = 0; o < 4; o++) {
      if (o === seat) continue;
      for (const r of pawns[o]) if (r >= 0 && r <= LAST_RING_R && abs(o, r) === square) return true;
    }
    return false;
  };
  const canUse = (seat: number, die: number) => {
    for (let i = 0; i < 4; i++) {
      const r = pawns[seat][i];
      if (r === YARD) {
        if (die === 5 && !blocked[seat][0] && others(seat, 0, i) < 2) return true;
        continue;
      }
      const to = r + die;
      if (r === HOME || to > HOME || !pathClear(seat, r, to)) continue;
      if (to <= LAST_RING_R) {
        if (others(seat, to, i) >= 2) continue;
        const a = abs(seat, to);
        if (SAFE[a] && opponentAt(seat, a)) continue;
      }
      return true;
    }
    return false;
  };

  /** Fills `exposed`, and for the full inputs who can hit whom next roll. */
  const threats = () => {
    if (full) {
      lossBy.fill(0);
      hitBy.fill(0);
    }
    for (let c = 0; c < 4; c++) {
      exposed[c] = 0;
      worst[c] = 0;
      for (let i = 0; i < 4; i++) {
        const r = pawns[c][i];
        if (r < 0 || r > LAST_RING_R || others(c, r, i)) continue;
        const a = abs(c, r);
        const safe = SAFE[a] === 1;
        if (safe && !full) continue;
        let near = false;
        let total = 0;
        for (let o = 0; o < 4; o++) {
          if (o === c) continue;
          let lo = 0;
          let hi = 0;
          if (safe) {
            // Only a pawn coming out onto its own start captures on a safe square.
            if (a === start[o] && yard[o] && !blocked[o][0]) [lo, hi] = EXIT;
          } else {
            for (const q of pawns[o]) {
              if (q < 0 || q > LAST_RING_R) continue;
              const dist = (a - abs(o, q) + FULL_TRACK) % FULL_TRACK;
              if (dist < 1 || dist > 12 || q + dist > LAST_RING_R || !pathClear(o, q, q + dist)) continue;
              if (dist <= 6) {
                near = true;
                lo |= DIRECT[dist][0];
                hi |= DIRECT[dist][1];
              }
              lo |= SUM[dist][0];
              hi |= SUM[dist][1];
            }
          }
          if (full && (lo || hi)) {
            const p = (bits(lo) + bits(hi)) / 36;
            const cost = (p * (r + 1)) / (HOME + 1);
            hitBy[c * 4 + o] += p;
            lossBy[c * 4 + o] += cost;
            total += cost;
          }
        }
        if (near) exposed[c]++;
        if (total > worst[c]) worst[c] = total;
      }
    }
  };

  return (state, perspective) => {
    const order = state.order;
    const me = order.indexOf(perspective);
    for (let c = 0; c < 4; c++) {
      pawns[c] = state.players[order[c]].pawns;
      start[c] = START_INDEX[order[c]];
      blocked[c].fill(0);
      yard[c] = 0;
      for (const r of pawns[c]) if (r === YARD) yard[c]++;
    }
    for (let o = 0; o < 4; o++) {
      for (let i = 0; i < 3; i++) {
        const r = pawns[o][i];
        if (r < 0 || r > LAST_RING_R || !pawns[o].includes(r, i + 1)) continue;
        for (let c = 0; c < 4; c++) {
          const rr = (abs(o, r) - start[c] + FULL_TRACK) % FULL_TRACK;
          if (rr <= LAST_RING_R) blocked[c][rr] = 1;
        }
      }
    }
    threats();

    z.set(b1);
    let ringPawns = 0;
    for (let k = 0; k < 4; k++) {
      const c = (me + k) % 4;
      const p = pawns[c];
      let finished = 0;
      let blockades = 0;
      let steps = 0;
      for (let i = 0; i < 4; i++) {
        const r = p[i];
        steps += r + 1;
        if (r === HOME) finished++;
        if (r < 0 || r === HOME) continue;
        if (r <= LAST_RING_R) ringPawns++;
        if (p.indexOf(r) < i) continue; // counted with the first pawn on this square
        const count = 1 + others(c, r, i);
        if (r <= LAST_RING_R) {
          const sq = (abs(c, r) - start[me] + FULL_TRACK) % FULL_TRACK;
          add(sq * 4 + k, Math.min(count / 2, 1));
          if (count >= 2) {
            blockades++;
            if (full) add(BASE_INPUTS + sq * 4 + k, 1);
          }
        } else add(272 + (r - HOME_ENTRANCE) * 4 + k, count / 4);
      }
      add(300 + k, yard[c] / 4);
      add(304 + k, finished / 4);
      add(313 + k, exposed[c] / 4);
      add(317 + k, blockades / 2);
      add(321 + k, steps / (HOME + 1) / 4);
    }
    // This input points one seat too far except after a double; kept as the nets learned it.
    const next = state.doubleStreak > 0 ? state.turnIndex : state.turnIndex + 1;
    add(308 + ((next - me + 4) % 4), 1);
    add(312, state.doubleStreak / 2);
    add(325, ringPawns / 16);

    if (full) {
      const at = BASE_INPUTS + PLANES;
      add(at + ((state.turnIndex - me + 4) % 4), 1); // who really rolls next
      for (let k = 0; k < 4; k++) {
        const c = (me + k) % 4;
        for (let j = 1; j < 4; j++) {
          const o = (c + j) % 4;
          add(at + 4 + k * 3 + j - 1, lossBy[c * 4 + o]);
          add(at + 16 + k * 3 + j - 1, hitBy[c * 4 + o]);
        }
        let within6 = 0;
        let within12 = 0;
        for (const r of pawns[c]) {
          if (r < 0 || r > LAST_RING_R) continue;
          if (!pathClear(c, r, r + 6)) within6++;
          else if (!pathClear(c, r, r + 12)) within12++;
        }
        let usable = 0;
        for (let die = 1; die <= 6; die++) if (canUse(c, die)) usable++;
        add(at + 28 + k, worst[c]);
        add(at + 32 + k, within6 / 4);
        add(at + 36 + k, within12 / 4);
        add(at + 40 + k, blocked[c][0]);
        add(at + 44 + k, usable / 6);
      }
    }

    let out = net.b2;
    if (!H2) {
      for (let h = 0; h < H; h++) if (z[h] > 0) out += z[h] * w2[h];
    } else {
      for (let j = 0; j < H2; j++) {
        let t = b2b[j];
        for (let h = 0; h < H; h++) if (z[h] > 0) t += z[h] * w2b[j * H + h];
        if (t > 0) out += t * w2[j];
      }
    }
    return 1 / (1 + Math.exp(-out));
  };
}
