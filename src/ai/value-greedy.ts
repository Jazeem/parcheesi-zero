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
 */
import type { GameState, Placement } from '../engine/types';
import { applyPlacementBookkeeping } from '../engine/turn';
import { finishRollToCheckpoint } from './mcts';
import type { ValueFn } from './value-net';
import type { BotPolicy } from './bots';

export function makeValueGreedyPolicy(valueOf: ValueFn): BotPolicy {
  return (state: GameState, options: Placement[], rng: () => number) => {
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
