/**
 * Asymmetric self-play data generation for the red-learner track: red plays
 * RANDOM_VALUE_MCTS_CONFIG (MCTS tree search + random rollout + value-net
 * cap-eval, reading the LIVE, continually-retrained src/ai/value-net-
 * weights.json), while blue/yellow/green all play a fast, no-search,
 * one-ply value-net-greedy policy (value-greedy.ts) reading the FROZEN
 * src/ai/value-net-weights-frozen-opponent.json snapshot — never retrained,
 * a fixed sparring partner across every round.
 *
 * Every pre-roll checkpoint is recorded, always encoded from RED's
 * perspective (red's label is "did red win this game", which is well-defined
 * regardless of whose turn it actually is at that checkpoint) — deliberately
 * NOT the old 4-perspective-per-checkpoint expansion
 * (generate-training-data.ts/train-value-net.ts), since blue/yellow/green are
 * following a different, static policy here: training red's network on their
 * perspective too would contradict "train only red's network." This must
 * match the distribution rollout()'s capEval==='network' branch actually
 * queries at inference time: that rollout plays ALL 4 seats forward (with
 * `leafRolloutPolicy`, not the seat policies here) and calls
 * valueOf(checkpoint, 'red') on whatever state the cap lands on — which can
 * be ANY seat's pre-roll turn, not just red's. An earlier version of this
 * script filtered to red-next-mover checkpoints only, which trained on 1/4 of
 * the states the network is actually evaluated on at inference time.
 *
 * Usage: tsx scripts/generate-redlearner-training-data.ts <gameCount> <seedOffset> <outFile>
 */
import { createInitialState } from '../src/engine/game';
import {
  applyPlacementBookkeeping,
  getMoveOptions,
  performRoll,
  settleUntilActionable,
  settleUntilActionableOrRoll,
  startGame,
} from '../src/engine/turn';
import type { Color, GameState } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import { mctsChoose, RANDOM_VALUE_MCTS_CONFIG } from '../src/ai/mcts';
import { loadValueFn } from './load-value-fn';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';
import type { BotPolicy } from '../src/ai/bots';
import { appendFileSync, writeFileSync } from 'fs';

interface CheckpointRow {
  players: GameState['players'];
  order: GameState['order'];
  turnIndex: number;
  doubleStreak: number;
  winner: GameState['winner'];
}

const gameCount = Number(process.argv[2] ?? 4);
const seedOffset = Number(process.argv[3] ?? 0);
const outFile = process.argv[4] ?? `scripts/data/redlearner_shard_${seedOffset}.ndjson`;

const frozenValueOf = loadValueFn('src/ai/value-net-weights-frozen-opponent.json');
const frozenPolicy = makeValueGreedyPolicy(frozenValueOf);

const redPolicy: BotPolicy = (s, o, r) => mctsChoose(s, o, r, RANDOM_VALUE_MCTS_CONFIG);
const seatPolicies: Record<Color, BotPolicy> = {
  red: redPolicy,
  blue: frozenPolicy,
  yellow: frozenPolicy,
  green: frozenPolicy,
};

const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));

writeFileSync(outFile, '');

let totalCheckpoints = 0;
const start = Date.now();

for (let g = 0; g < gameCount; g++) {
  const rng = mulberry32(seedOffset * 1_000_000 + g * 7919 + 1);
  let state = startGame(createInitialState(seats), rng);

  const checkpoints: Omit<CheckpointRow, 'winner'>[] = [];
  let guard = 0;

  while (!state.winner && guard < 8000) {
    guard++;
    const color = state.order[state.turnIndex];
    const options = getMoveOptions(state);
    const placement = seatPolicies[color](state, options, rng);
    const afterPlacement = applyPlacementBookkeeping(state, placement);

    if (afterPlacement.winner) {
      state = afterPlacement;
      break;
    }

    const settled = settleUntilActionableOrRoll(afterPlacement);
    if (!settled.needsRoll) {
      state = settled.state;
      continue;
    }

    checkpoints.push({
      players: settled.state.players,
      order: settled.state.order,
      turnIndex: settled.state.turnIndex,
      doubleStreak: settled.state.doubleStreak,
    });

    const rolled = performRoll(settled.state, rng, settled.streakBase);
    state = settleUntilActionable(rolled, rng);
  }

  const winner = state.winner;
  const lines = checkpoints.map((c) => JSON.stringify({ ...c, winner } satisfies CheckpointRow)).join('\n') + '\n';
  appendFileSync(outFile, lines);
  totalCheckpoints += checkpoints.length;

  console.log(
    `game ${g + 1}/${gameCount}: winner=${winner ?? 'none'} checkpoints=${checkpoints.length} elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`,
  );
}

console.log(`SHARD_DONE ${JSON.stringify({ seedOffset, gameCount, totalCheckpoints, outFile })}`);
