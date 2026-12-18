/**
 * A stable, model-free yardstick for comparing bots across the project's
 * whole history on equal terms: win rate vs. 3 random bots, independent
 * samples (not paired — there's nothing to pair against). Every entry on
 * BENCHMARKS.md's "progress ladder" uses this exact methodology so the
 * numbers are directly comparable to each other, regardless of which era of
 * the codebase produced the bot being measured.
 *
 * Usage: tsx scripts/benchmark-vs-random.ts <gameCount> <seedOffset> <config>
 *   config: 'heuristic-only' (one-ply chooseGreedyPlacement, no search) |
 *     'value-greedy' (one-ply value-net-greedy, no search — makeValueGreedyPolicy) |
 *     'random' (uniformly random, a same-sample-size baseline) |
 *     'rollout' | 'hybrid' | 'randomValue' (named MctsConfig presets) |
 *     raw JSON MctsConfig override merged onto DEFAULT_MCTS_CONFIG |
 *     '{"algo":"expectimax","beam":6}' (2-ply expectimax, the live bot's search).
 *   For 'randomValue'/'network', src/ai/value-net-weights.json is read at
 *   process start (a static import, bundled once) — swap that file before
 *   invoking this script to benchmark a specific historical net snapshot.
 * opponent (5th arg, default 'random'): 'random' | 'heuristic' — policy for
 *   the other 3 seats.
 */
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import type { Color } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import type { BotPolicy } from '../src/ai/bots';
import { heuristicPolicy, randomPolicy } from '../src/ai/bots';
import type { MctsConfig } from '../src/ai/mcts';
import { mctsChoose, DEFAULT_MCTS_CONFIG, RANDOM_VALUE_MCTS_CONFIG } from '../src/ai/mcts';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';
import { valueOf } from '../src/ai/value-net';
import { expectimaxChoose } from '../src/ai/expectimax';

const NAMED_CONFIGS: Record<string, MctsConfig> = {
  rollout: DEFAULT_MCTS_CONFIG,
  network: { ...DEFAULT_MCTS_CONFIG, leafEval: 'network' },
  hybrid: { ...DEFAULT_MCTS_CONFIG, leafEval: 'hybrid', hybridLambda: 0.5 },
  randomValue: RANDOM_VALUE_MCTS_CONFIG,
};

function resolvePolicy(name: string): BotPolicy {
  if (name === 'heuristic-only') return heuristicPolicy;
  if (name === 'value-greedy') return makeValueGreedyPolicy(valueOf, 0);
  if (name === 'random') return randomPolicy;
  if (name.startsWith('{')) {
    const parsed = JSON.parse(name);
    if (parsed.algo === 'expectimax') {
      const cfg = {
        valueFn: valueOf,
        beam: parsed.beam ?? 6,
        maxLeaves: parsed.maxLeaves ?? 2000,
        blend: parsed.blend ?? 1,
        depth: parsed.depth ?? 1,
      };
      return (s, o) => expectimaxChoose(s, o, cfg);
    }
    const config = { ...DEFAULT_MCTS_CONFIG, ...parsed };
    return (s, o, r) => mctsChoose(s, o, r, config);
  }
  const config = NAMED_CONFIGS[name];
  if (!config) throw new Error(`Unknown config name: ${name}`);
  return (s, o, r) => mctsChoose(s, o, r, config);
}

function playGame(policy: BotPolicy, opponent: BotPolicy, diceRng: Rng, decisionRng: Rng): Color | null {
  const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
  const seatPolicies: Record<Color, BotPolicy> = { red: policy, blue: opponent, yellow: opponent, green: opponent };
  let state = startGame(createInitialState(seats), diceRng);
  let guard = 0;
  while (!state.winner && guard < 8000) {
    guard++;
    const color = state.order[state.turnIndex];
    const options = getMoveOptions(state);
    const choice = seatPolicies[color](state, options, decisionRng);
    const afterPlacement = applyPlacementBookkeeping(state, choice);
    if (afterPlacement.winner) {
      state = afterPlacement;
      break;
    }
    state = settleUntilActionable(afterPlacement, diceRng);
  }
  return state.winner;
}

const gameCount = Number(process.argv[2] ?? 25);
const seedOffset = Number(process.argv[3] ?? 0);
const configName = process.argv[4] ?? 'rollout';
const opponentName = process.argv[5] ?? 'random';
const policy = resolvePolicy(configName);
const opponent = opponentName === 'heuristic' ? heuristicPolicy : randomPolicy;

let wins = 0;
let noWinner = 0;
const start = Date.now();

for (let i = 0; i < gameCount; i++) {
  const seed = seedOffset + i;
  const winner = playGame(policy, opponent, mulberry32(seed), mulberry32(seed * 7919 + 1_000_003));
  if (winner === 'red') wins++;
  if (!winner) noWinner++;
  if ((i + 1) % 5 === 0) {
    console.error(`[seed ${seedOffset}] game ${i + 1}/${gameCount} done, elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`);
  }
}

console.log(`SHARD_RESULT ${JSON.stringify({ config: configName, opponent: opponentName, seedOffset, n: gameCount, wins, noWinner })}`);
