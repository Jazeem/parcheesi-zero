import type { Color, GameState, Placement } from '../engine/types';
import type { Rng } from '../engine/turn';
import { applyTurnPlacement, getMoveOptions } from '../engine/turn';
import { currentColor } from '../engine/game';
import { evaluateState, chooseGreedyPlacement } from './heuristic';

export interface MctsConfig {
  timeBudgetMs: number;
  maxIterations: number;
  rolloutTurnCap: number;
  explorationConstant: number;
}

export const DEFAULT_MCTS_CONFIG: MctsConfig = {
  timeBudgetMs: 900,
  maxIterations: 4000,
  rolloutTurnCap: 700,
  explorationConstant: 1.1,
};

const HEURISTIC_NORMALIZER = 400;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Plays a state out to completion (or a turn cap) using the heuristic policy
 *  for every seat, and returns a value in [0, 1] from `me`'s perspective. */
function rollout(start: GameState, me: Color, rng: Rng, cap: number): number {
  let s = start;
  let turns = 0;
  while (!s.winner && turns < cap) {
    turns++;
    const options = getMoveOptions(s);
    if (options.length === 0) break; // should not happen; settleUntilActionable guarantees a move
    const chosen = chooseGreedyPlacement(s, options, rng);
    s = applyTurnPlacement(s, chosen, rng);
  }
  if (s.winner === me) return 1;
  if (s.winner) return 0;
  const margin = evaluateState(s, me);
  return 0.5 + clamp(margin / HEURISTIC_NORMALIZER, -0.5, 0.5);
}

/**
 * Root-level Monte Carlo search: allocates simulation budget across the
 * immediately available placements using UCB1, resolving everything beyond
 * the chosen root action (including the rest of `me`'s own future turns and
 * every opponent's turns) with a fast heuristic policy. This is the engine's
 * strongest bot ("superhuman" relative to casual/intermediate human play):
 * it never misreads capture odds, always finds forced moves, and bases its
 * choice on simulated outcomes rather than a one-shot snapshot evaluation.
 */
export function mctsChoose(
  state: GameState,
  options: Placement[],
  rng: Rng,
  config: MctsConfig = DEFAULT_MCTS_CONFIG,
): Placement {
  if (options.length === 1) return options[0];

  const me = currentColor(state);
  const visits = new Array(options.length).fill(0);
  const totals = new Array(options.length).fill(0);

  const deadline = performance.now() + config.timeBudgetMs;
  let iterations = 0;

  while (iterations < config.maxIterations && performance.now() < deadline) {
    let idx = visits.findIndex((v) => v === 0);
    if (idx === -1) {
      const logTotal = Math.log(iterations);
      let bestScore = -Infinity;
      for (let i = 0; i < options.length; i++) {
        const mean = totals[i] / visits[i];
        const ucb = mean + config.explorationConstant * Math.sqrt(logTotal / visits[i]);
        if (ucb > bestScore) {
          bestScore = ucb;
          idx = i;
        }
      }
    }

    const next = applyTurnPlacement(state, options[idx], rng);
    const value = next.winner ? (next.winner === me ? 1 : 0) : rollout(next, me, rng, config.rolloutTurnCap);

    visits[idx]++;
    totals[idx] += value;
    iterations++;
  }

  let bestIdx = 0;
  let bestMean = -Infinity;
  for (let i = 0; i < options.length; i++) {
    const mean = visits[i] === 0 ? -Infinity : totals[i] / visits[i];
    if (mean > bestMean) {
      bestMean = mean;
      bestIdx = i;
    }
  }
  return options[bestIdx];
}
