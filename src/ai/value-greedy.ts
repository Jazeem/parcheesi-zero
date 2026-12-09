/**
 * One-ply, no-search value-net-greedy policy: for each candidate move,
 * finishes out the rest of the current roll's remaining pending dice/bonus
 * moves via a quick random continuation (finishRollToCheckpoint, mcts.ts) to
 * reach the dice-independent pre-roll checkpoint the value net was trained
 * on — scoring a mid-roll state directly would mislabel encodeState's
 * nextMover feature, the same correctness issue documented on
 * MctsConfig.rolloutCapEval. Used as a fast, non-learning opponent for the
 * asymmetric red-learner self-play track (see generate-redlearner-training-
 * data.ts): intentionally has no tree search, so it's cheap enough to play 3
 * of these per game without materially slowing self-play generation down.
 *
 * `epsilon` (default 0, fully deterministic — the benchmark's own yardstick
 * stays unchanged by default) optionally makes this epsilon-greedy: with
 * probability `epsilon`, picks a uniformly random legal option instead of
 * the greedy-best one. Intended for self-play DATA GENERATION only (see
 * generate-redlearner-training-data.ts) — the opponents were otherwise fully
 * deterministic given a state, so across hundreds of self-play games the
 * only source of state diversity was dice rolls, not opponent strategy;
 * this gives red new positions to learn from instead of always facing the
 * same reachable set of lines.
 */
import type { GameState, Placement } from '../engine/types';
import { applyPlacementBookkeeping } from '../engine/turn';
import { finishRollToCheckpoint } from './mcts';
import type { ValueFn } from './value-net';
import type { BotPolicy } from './bots';

export function makeValueGreedyPolicy(valueOf: ValueFn, epsilon = 0): BotPolicy {
  return (state: GameState, options: Placement[], rng: () => number) => {
    if (epsilon > 0 && rng() < epsilon) {
      return options[Math.floor(rng() * options.length)];
    }
    const mover = options[0].pawn.color;
    let best: Placement[] = [];
    let bestScore = -Infinity;
    for (const opt of options) {
      const after = applyPlacementBookkeeping(state, opt);
      const score = after.winner
        ? after.winner === mover
          ? 1
          : 0
        : valueOf(finishRollToCheckpoint(after, 'random', rng), mover);
      if (score > bestScore + 1e-9) {
        bestScore = score;
        best = [opt];
      } else if (Math.abs(score - bestScore) <= 1e-9) {
        best.push(opt);
      }
    }
    return best[Math.floor(rng() * best.length)];
  };
}
