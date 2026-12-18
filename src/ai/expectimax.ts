/**
 * 2-ply expectimax over the value net.
 *
 * The network-leaf MCTS (mcts.ts, leafEval 'network') only searches the
 * mover's own current roll: every leaf is the next pre-roll checkpoint,
 * scored by a deterministic net, so extra iterations just re-visit the same
 * leaves. This looks one chance-ply further: for the best few end-of-roll
 * positions (by the 1-ply net value), it averages over all 21 distinct rolls
 * of whoever moves next, assumes they answer with their own net-greedy full
 * roll sequence, and scores the result for the searching player. Classic
 * backgammon-bot "2-ply" (TD-Gammon style), with 1-ply beam pruning.
 */
import type { Color, GameState, Placement } from '../engine/types';
import { applyPlacementBookkeeping, getMoveOptions, performRoll, settleUntilActionableOrRoll } from '../engine/turn';
import { valueOf, type ValueFn } from './value-net';
import { mulberry32 } from '../engine/rng';

export interface ExpectimaxConfig {
  valueFn: ValueFn;
  /** How many of the best 1-ply candidates get the 2-ply look-ahead. */
  beam: number;
  /** Safety cap on enumerated roll sequences per enumeration. */
  maxLeaves: number;
  /** Weight of the 2-ply value; the rest is the 1-ply value. 1 = pure 2-ply. */
  blend: number;
  /** Chance plies to look ahead (default 1 = the next mover's roll only).
   *  2 also averages over the following mover's roll after the reply. */
  depth?: number;
  /** >0: instead of assuming the next mover plays its net-greedy reply,
   *  weight every reply by softmax(value / replyTemp) (a soft opponent model).
   *  0 / undefined = greedy. Depth-1 only. */
  replyTemp?: number;
  /** >0: subtract threatLambda * (expected value lost to captures by the
   *  opponents who move AFTER the next mover) from each candidate's 2-ply
   *  value. The chance node only models the next mover, so threats from the
   *  2nd/3rd opponents are otherwise left to the net alone. 0 = off. */
  threatLambda?: number;
  /** Rollout tie-breaker: when candidates' 2-ply values are within `eps` of
   *  the best, re-score each such candidate by `n` short rollouts of `steps`
   *  rolls (all players net-greedy, real dice, the same dice sequences for
   *  every candidate), ending in a net evaluation. Off when undefined. */
  rollouts?: { n: number; steps: number; eps: number };
}

interface Leaf {
  first: Placement;
  state: GameState;
  /** Set when the sequence ended the game. */
  winner: Color | null;
  streakBase: number;
}

const ROLLS: Array<[number, number, number]> = [];
for (let a = 1; a <= 6; a++) for (let b = a; b <= 6; b++) ROLLS.push([a, b, a === b ? 1 / 36 : 2 / 36]);

function fixedDiceRng(d1: number, d2: number): () => number {
  let i = 0;
  return () => ((i++ === 0 ? d1 : d2) - 0.5) / 6;
}

function leafKey(s: GameState): string {
  const p = s.players;
  return `${p.red.pawns.join(',')}|${p.green.pawns.join(',')}|${p.yellow.pawns.join(',')}|${p.blue.pawns.join(',')}|${s.turnIndex}|${s.doubleStreak}`;
}

/** Every distinct way to play out the current roll from `state` (whose
 *  current player has a decision to make), down to the next pre-roll
 *  checkpoint or a win. Leaves are deduplicated by resulting position. */
function enumerateSequences(state: GameState, options: Placement[], maxLeaves: number): Leaf[] {
  const leaves: Leaf[] = [];
  const seen = new Set<string>();
  const visit = (s: GameState, opts: Placement[], first: Placement | null) => {
    for (const opt of opts) {
      if (leaves.length >= maxLeaves) return;
      const f = first ?? opt;
      const after = applyPlacementBookkeeping(s, opt);
      if (after.winner) {
        leaves.push({ first: f, state: after, winner: after.winner, streakBase: 0 });
        continue;
      }
      const settled = settleUntilActionableOrRoll(after);
      if (settled.needsRoll) {
        const k = leafKey(settled.state);
        if (seen.has(k)) continue;
        seen.add(k);
        leaves.push({ first: f, state: settled.state, winner: null, streakBase: settled.streakBase });
      } else {
        visit(settled.state, getMoveOptions(settled.state), f);
      }
    }
  };
  visit(state, options, null);
  return leaves;
}

function leafValue(leaf: Leaf, color: Color, valueFn: ValueFn): number {
  if (leaf.winner) return leaf.winner === color ? 1 : 0;
  return valueFn(leaf.state, color);
}

/** Expected value for `me` of a pre-roll checkpoint, averaging over the next
 *  mover's 21 rolls, each answered by that mover's net-greedy best sequence. */
function chanceValue(checkpoint: GameState, streakBase: number, me: Color, cfg: ExpectimaxConfig, depth = cfg.depth ?? 1): number {
  let total = 0;
  for (const [d1, d2, p] of ROLLS) {
    const rolled = performRoll(checkpoint, fixedDiceRng(d1, d2), streakBase);
    const settled = settleUntilActionableOrRoll(rolled);
    let v: number;
    if (settled.state.winner) v = settled.state.winner === me ? 1 : 0;
    else if (settled.needsRoll) v = cfg.valueFn(settled.state, me);
    else {
      const mover = settled.state.order[settled.state.turnIndex];
      const replies = enumerateSequences(settled.state, getMoveOptions(settled.state), cfg.maxLeaves);
      let best = replies[0];
      let bestV = -Infinity;
      for (const r of replies) {
        const rv = leafValue(r, mover, cfg.valueFn);
        if (rv > bestV) {
          bestV = rv;
          best = r;
        }
      }
      if (cfg.replyTemp && depth === 1) {
        let z = 0;
        let acc = 0;
        for (const r of replies) {
          const w = Math.exp((leafValue(r, mover, cfg.valueFn) - bestV) / cfg.replyTemp);
          z += w;
          acc += w * leafValue(r, me, cfg.valueFn);
        }
        v = acc / z;
      } else if (depth > 1 && !best.winner) v = chanceValue(best.state, best.streakBase, me, cfg, depth - 1);
      else v = mover === me ? bestV : leafValue(best, me, cfg.valueFn);
    }
    total += p * v;
  }
  return total;
}

function yardCount(pawns: readonly number[]): number {
  let n = 0;
  for (const p of pawns) if (p === -1) n++;
  return n;
}

/** Expected value `me` loses at `leaf` to captures by each opponent other
 *  than the next mover, each considered moving from `leaf` with each of its
 *  21 rolls. When a roll allows capturing one of my pawns, assume the capture
 *  that is worst for me. Penalties from different opponents are summed. */
export function threatPenalty(leaf: Leaf, me: Color, cfg: ExpectimaxConfig): number {
  const s = leaf.state;
  const next = s.order[s.turnIndex];
  const myYard = yardCount(s.players[me].pawns);
  const base = cfg.valueFn(s, me);
  let pen = 0;
  for (let oi = 0; oi < s.order.length; oi++) {
    const o = s.order[oi];
    if (o === me || o === next) continue;
    const st: GameState = { ...s, turnIndex: oi, doubleStreak: 0, diceQueue: [], bonusMoves: [], lastBlockadeBreakTo: null };
    for (const [d1, d2, p] of ROLLS) {
      const settled = settleUntilActionableOrRoll(performRoll(st, fixedDiceRng(d1, d2), 0));
      if (settled.state.winner || settled.needsRoll) continue;
      const seqs = enumerateSequences(settled.state, getMoveOptions(settled.state), cfg.maxLeaves);
      let worst = base;
      for (const q of seqs) {
        if (yardCount(q.state.players[me].pawns) <= myYard) continue;
        const v = q.winner ? (q.winner === me ? 1 : 0) : cfg.valueFn(q.state, me);
        if (v < worst) worst = v;
      }
      pen += p * (base - worst);
    }
  }
  return pen;
}

/** Caches net evaluations for the duration of one decision: the same
 *  position is often reached through different lines (and scored for both
 *  the mover and the searching player), especially at depth 2. */
function memoValueFn(valueFn: ValueFn): ValueFn {
  const cache = new Map<string, number>();
  return (s, color) => {
    const k = leafKey(s) + color;
    let v = cache.get(k);
    if (v === undefined) {
      v = valueFn(s, color);
      cache.set(k, v);
    }
    return v;
  };
}

/** Mean value for `me` of `n` greedy rollouts of `steps` rolls from a
 *  pre-roll checkpoint. Rollout i always uses dice from mulberry32(1000 + i),
 *  so different candidates are compared on identical dice (common random
 *  numbers), which removes most of the sampling noise from the comparison. */
function rolloutValue(leaf: Leaf, me: Color, cfg: ExpectimaxConfig, n: number, steps: number): number {
  let total = 0;
  for (let i = 0; i < n; i++) {
    const rng = mulberry32(1000 + i);
    let state = leaf.state;
    let streakBase = leaf.streakBase;
    let v: number | null = null;
    for (let k = 0; k < steps; k++) {
      const settled = settleUntilActionableOrRoll(performRoll(state, rng, streakBase));
      if (settled.state.winner) { v = settled.state.winner === me ? 1 : 0; break; }
      if (settled.needsRoll) { state = settled.state; streakBase = settled.streakBase; continue; }
      const mover = settled.state.order[settled.state.turnIndex];
      const seqs = enumerateSequences(settled.state, getMoveOptions(settled.state), cfg.maxLeaves);
      let best = seqs[0];
      let bestV = -Infinity;
      for (const q of seqs) {
        const qv = leafValue(q, mover, cfg.valueFn);
        if (qv > bestV) { bestV = qv; best = q; }
      }
      if (best.winner) { v = best.winner === me ? 1 : 0; break; }
      state = best.state;
      streakBase = best.streakBase;
    }
    total += v ?? cfg.valueFn(state, me);
  }
  return total / n;
}

export function expectimaxChoose(state: GameState, options: Placement[], baseCfg: ExpectimaxConfig): Placement {
  if (options.length === 1) return options[0];
  const cfg = { ...baseCfg, valueFn: memoValueFn(baseCfg.valueFn) };
  const me = state.order[state.turnIndex];
  const leaves = enumerateSequences(state, options, cfg.maxLeaves);
  if (leaves.length === 0) return options[0];
  const scored = leaves.map((l) => ({ l, v1: leafValue(l, me, cfg.valueFn) }));
  scored.sort((a, b) => b.v1 - a.v1);
  if (scored[0].l.winner === me) return scored[0].l.first;
  // Only distinct first moves matter for the decision, but the best line per
  // first move is what we commit to evaluating; keep the top `beam` leaves.
  const cand = scored.slice(0, Math.max(1, cfg.beam));
  if (cand.length === 1) return cand[0].l.first;
  let bestFirst = cand[0].l.first;
  let bestV = -Infinity;
  const vals: number[] = [];
  for (const c of cand) {
    const v2 = c.l.winner ? (c.l.winner === me ? 1 : 0) : chanceValue(c.l.state, c.l.streakBase, me, cfg);
    let v = cfg.blend * v2 + (1 - cfg.blend) * c.v1;
    if (cfg.threatLambda && !c.l.winner) v -= cfg.threatLambda * threatPenalty(c.l, me, cfg);
    vals.push(v);
    if (v > bestV) {
      bestV = v;
      bestFirst = c.l.first;
    }
  }
  const ro = cfg.rollouts;
  if (ro) {
    const close = cand.map((c, i) => ({ c, v: vals[i] })).filter((x) => !x.c.l.winner && bestV - x.v <= ro.eps);
    if (close.length > 1) {
      let bestR = -Infinity;
      for (const x of close) {
        const r = rolloutValue(x.c.l, me, cfg, ro.n, ro.steps);
        if (r > bestR) { bestR = r; bestFirst = x.c.l.first; }
      }
    }
  }
  return bestFirst;
}

/** The live browser bot as of 2026-12-15: 2-ply, beam 6, on the live net.
 *  Beat network-leaf MCTS with the same net 62% in same-table head-to-heads
 *  (BENCHMARKS.md). Beam 16 was no better. */
export const LIVE_EXPECTIMAX_CONFIG: ExpectimaxConfig = {
  valueFn: valueOf, beam: 6, maxLeaves: 2000, blend: 1, depth: 1,
  // Near-ties (within 0.01) re-ranked by 42 short net-greedy rollouts (4 turns); SPRT-confirmed +3.9 pts vs no rollouts.
  rollouts: { n: 42, steps: 4, eps: 0.01 },
};

/** Each color's value (COLORS order) of a pre-roll checkpoint, averaged over
 *  the mover's 21 rolls, each answered by the mover's net-greedy best full
 *  roll. Used to label training positions with a one-roll look-ahead of the
 *  net itself (scripts/label-search-values.ts) instead of the noisy game
 *  outcome alone. */
export function lookaheadValues(checkpoint: GameState, valueFn: ValueFn, maxLeaves = 2000): number[] {
  const colors: Color[] = ['red', 'green', 'yellow', 'blue'];
  const total = [0, 0, 0, 0];
  for (const [d1, d2, p] of ROLLS) {
    const rolled = performRoll(checkpoint, fixedDiceRng(d1, d2), checkpoint.doubleStreak);
    const settled = settleUntilActionableOrRoll(rolled);
    let leaf: Leaf;
    if (settled.state.winner || settled.needsRoll) {
      leaf = { first: undefined as unknown as Placement, state: settled.state, winner: settled.state.winner, streakBase: 0 };
    } else {
      const mover = settled.state.order[settled.state.turnIndex];
      const replies = enumerateSequences(settled.state, getMoveOptions(settled.state), maxLeaves);
      leaf = replies[0];
      let bestV = -Infinity;
      for (const r of replies) {
        const rv = leafValue(r, mover, valueFn);
        if (rv > bestV) {
          bestV = rv;
          leaf = r;
        }
      }
    }
    for (let i = 0; i < 4; i++) total[i] += p * leafValue(leaf, colors[i], valueFn);
  }
  return total;
}

const LABEL_COLORS: Color[] = ['red', 'green', 'yellow', 'blue'];

/** Every color's value (COLORS order) of a pre-roll checkpoint at the 2-ply
 *  chance node: the next mover's 21 rolls, each answered net-greedily. The
 *  reply choice depends only on the mover, so one tree serves all colors. */
function chanceValues(checkpoint: GameState, streakBase: number, valueFn: ValueFn, maxLeaves: number): number[] {
  const total = [0, 0, 0, 0];
  for (const [d1, d2, p] of ROLLS) {
    const rolled = performRoll(checkpoint, fixedDiceRng(d1, d2), streakBase);
    const settled = settleUntilActionableOrRoll(rolled);
    let leaf: Leaf;
    if (settled.state.winner || settled.needsRoll) {
      leaf = { first: undefined as unknown as Placement, state: settled.state, winner: settled.state.winner, streakBase: 0 };
    } else {
      const mover = settled.state.order[settled.state.turnIndex];
      const replies = enumerateSequences(settled.state, getMoveOptions(settled.state), maxLeaves);
      leaf = replies[0];
      let bestV = -Infinity;
      for (const r of replies) {
        const rv = leafValue(r, mover, valueFn);
        if (rv > bestV) {
          bestV = rv;
          leaf = r;
        }
      }
    }
    for (let i = 0; i < 4; i++) total[i] += p * leafValue(leaf, LABEL_COLORS[i], valueFn);
  }
  return total;
}

/** Like lookaheadValues, but the mover answers each of its 21 rolls with the
 *  live 2-ply expectimax decision (top `beam` sequences by 1-ply value, each
 *  scored by its chance node), and the label is that chance node's value for
 *  every color: a one-ply-deeper teacher than lookaheadValues. ~100x slower. */
export function deepLookaheadValues(checkpoint: GameState, baseValueFn: ValueFn, beam = 6, maxLeaves = 2000): number[] {
  const valueFn = memoValueFn(baseValueFn);
  const total = [0, 0, 0, 0];
  for (const [d1, d2, p] of ROLLS) {
    const rolled = performRoll(checkpoint, fixedDiceRng(d1, d2), checkpoint.doubleStreak);
    const settled = settleUntilActionableOrRoll(rolled);
    let vec: number[];
    if (settled.state.winner) {
      vec = LABEL_COLORS.map((c) => (settled.state.winner === c ? 1 : 0));
    } else if (settled.needsRoll) {
      vec = chanceValues(settled.state, settled.streakBase, valueFn, maxLeaves);
    } else {
      const mover = settled.state.order[settled.state.turnIndex];
      const mi = LABEL_COLORS.indexOf(mover);
      const seqs = enumerateSequences(settled.state, getMoveOptions(settled.state), maxLeaves)
        .map((l) => ({ l, v1: leafValue(l, mover, valueFn) }))
        .sort((a, b) => b.v1 - a.v1)
        .slice(0, Math.max(1, beam));
      vec = [0, 0, 0, 0];
      let bestV = -Infinity;
      for (const { l } of seqs) {
        const cv = l.winner
          ? LABEL_COLORS.map((c) => (l.winner === c ? 1 : 0))
          : chanceValues(l.state, l.streakBase, valueFn, maxLeaves);
        if (cv[mi] > bestV) {
          bestV = cv[mi];
          vec = cv;
        }
      }
    }
    for (let i = 0; i < 4; i++) total[i] += p * vec[i];
  }
  return total;
}
