/**
 * The live bot: 2-ply expectimax over the value net.
 *
 * For the current roll it enumerates every distinct way to play it out, keeps
 * the best `beam` resulting positions by the net's 1-ply value, and scores
 * each by averaging over all 21 distinct rolls of whoever moves next, assuming
 * they answer with their own net-greedy full-roll sequence. Classic
 * backgammon-bot "2-ply" (TD-Gammon style), with 1-ply beam pruning.
 *
 * Near-ties are then broken by short rollouts (see `rollouts`).
 */
import type { Color, GameState, Placement } from '../engine/types';
import { COLORS } from '../engine/types';
import { applyPlacementBookkeeping, getMoveOptions, performRoll, settleUntilActionableOrRoll } from '../engine/turn';
import { valueOf, type ValueFn } from './value-net';
import { mulberry32 } from '../engine/rng';

export interface ExpectimaxConfig {
  valueFn: ValueFn;
  /** How many of the best 1-ply candidates get the 2-ply look-ahead. */
  beam: number;
  /** Safety cap on enumerated roll sequences per enumeration. */
  maxLeaves: number;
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

/** The position after the next mover's roll (d1, d2) from a pre-roll
 *  checkpoint, answered by that mover's net-greedy full-roll sequence (or
 *  directly, if the roll leaves nothing to decide). */
function afterGreedyReply(checkpoint: GameState, streakBase: number, d1: number, d2: number, valueFn: ValueFn, maxLeaves: number): Leaf {
  const settled = settleUntilActionableOrRoll(performRoll(checkpoint, fixedDiceRng(d1, d2), streakBase));
  if (settled.state.winner || settled.needsRoll) {
    return { first: undefined as unknown as Placement, state: settled.state, winner: settled.state.winner, streakBase: settled.streakBase };
  }
  const mover = settled.state.order[settled.state.turnIndex];
  const replies = enumerateSequences(settled.state, getMoveOptions(settled.state), maxLeaves);
  let best = replies[0];
  let bestV = -Infinity;
  for (const r of replies) {
    const rv = leafValue(r, mover, valueFn);
    if (rv > bestV) {
      bestV = rv;
      best = r;
    }
  }
  return best;
}

/** `me`'s expected value of a pre-roll checkpoint: the 2-ply chance node. */
function chanceValue(checkpoint: GameState, streakBase: number, me: Color, cfg: ExpectimaxConfig): number {
  let total = 0;
  for (const [d1, d2, p] of ROLLS) {
    total += p * leafValue(afterGreedyReply(checkpoint, streakBase, d1, d2, cfg.valueFn, cfg.maxLeaves), me, cfg.valueFn);
  }
  return total;
}

/** Caches net evaluations for the duration of one decision: the same
 *  position is often reached through different lines and scored for both
 *  the mover and the searching player. */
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
      if (settled.state.winner) {
        v = settled.state.winner === me ? 1 : 0;
        break;
      }
      if (settled.needsRoll) {
        state = settled.state;
        streakBase = settled.streakBase;
        continue;
      }
      const mover = settled.state.order[settled.state.turnIndex];
      const seqs = enumerateSequences(settled.state, getMoveOptions(settled.state), cfg.maxLeaves);
      let best = seqs[0];
      let bestV = -Infinity;
      for (const q of seqs) {
        const qv = leafValue(q, mover, cfg.valueFn);
        if (qv > bestV) {
          bestV = qv;
          best = q;
        }
      }
      if (best.winner) {
        v = best.winner === me ? 1 : 0;
        break;
      }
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
  const cand = scored.slice(0, Math.max(1, cfg.beam));
  if (cand.length === 1) return cand[0].l.first;

  let bestFirst = cand[0].l.first;
  let bestV = -Infinity;
  const vals: number[] = [];
  for (const c of cand) {
    const v = c.l.winner ? (c.l.winner === me ? 1 : 0) : chanceValue(c.l.state, c.l.streakBase, me, cfg);
    vals.push(v);
    if (v > bestV) {
      bestV = v;
      bestFirst = c.l.first;
    }
  }

  const ro = cfg.rollouts;
  if (ro) {
    const close = cand.filter((c, i) => !c.l.winner && bestV - vals[i] <= ro.eps);
    if (close.length > 1) {
      let bestR = -Infinity;
      for (const c of close) {
        const r = rolloutValue(c.l, me, cfg, ro.n, ro.steps);
        if (r > bestR) {
          bestR = r;
          bestFirst = c.l.first;
        }
      }
    }
  }
  return bestFirst;
}

/** The live browser bot: 2-ply, beam 6, on the live net, with the rollout
 *  tie-breaker (near-ties within 0.01 re-ranked by 42 four-roll net-greedy
 *  rollouts; SPRT-confirmed +3.9 points vs no rollouts, see BENCHMARKS.md). */
export const LIVE_EXPECTIMAX_CONFIG: ExpectimaxConfig = {
  valueFn: valueOf,
  beam: 6,
  maxLeaves: 2000,
  rollouts: { n: 42, steps: 4, eps: 0.01 },
};

/** Each colour's value (COLORS order) of a pre-roll checkpoint after a
 *  one-roll look-ahead of the net itself: the mover's 21 rolls, each answered
 *  net-greedily. The training label written by scripts/label-search-values.ts. */
export function lookaheadValues(checkpoint: GameState, valueFn: ValueFn, maxLeaves = 2000): number[] {
  const total = [0, 0, 0, 0];
  for (const [d1, d2, p] of ROLLS) {
    const leaf = afterGreedyReply(checkpoint, checkpoint.doubleStreak, d1, d2, valueFn, maxLeaves);
    for (let i = 0; i < 4; i++) total[i] += p * leafValue(leaf, COLORS[i], valueFn);
  }
  return total;
}
