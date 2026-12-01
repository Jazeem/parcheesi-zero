/**
 * Paired (common-random-numbers) benchmark: compares two MCTS leaf-eval
 * configs playing the same seat (red) against 3 opponent-policy bots,
 * replaying each seed under BOTH configs with the exact same dice sequence.
 *
 * Previously every benchmark script threaded one shared `rng` through both
 * dice draws (performRoll, inside startGame/settleUntilActionable) AND
 * policy decisions (MCTS rollouts, heuristic tie-breaks, random-policy
 * picks). Two configs that consume different amounts of decision-time
 * randomness (e.g. 'rollout' burns hundreds of rng() calls per leaf,
 * 'network' burns zero) silently desync the *dice* sequence from the first
 * decision onward even when "the same seed" is used for both — so two
 * independent 104-game samples were the only thing ever being compared,
 * with no luck-cancellation at all.
 *
 * This script uses two independent rng streams per game: `diceRng` (passed
 * only to startGame/settleUntilActionable, which call performRoll — see its
 * doc comment: the roll itself is the only non-deterministic step) and
 * `decisionRng` (passed only to the seat policies). Re-seeding `diceRng`
 * identically for the paired A/B game of a given seed means both games draw
 * from the exact same sequence of dice pairs — a classic variance-reduction
 * trick (common random numbers). This isn't a perfect turn-by-turn lockstep:
 * a capture or reaching home grants a bonus-move impulse before the next
 * real roll, so once the two games' decisions diverge enough to differ on
 * whether a bonus move happens, the Nth draw from the shared dice sequence
 * can land on a different turn/color in each game. It still meaningfully
 * reduces variance (both games see the same underlying luck, just not always
 * aligned to the same turn after a divergence) — nowhere near as strong as
 * true lockstep, but a real improvement over two fully independent samples,
 * which shared no luck-cancellation at all.
 *
 * Reports both configs' raw win rates (comparable to prior independent-
 * sample BENCHMARKS.md entries) and the paired win differential with its
 * own standard error — the statistically meaningful number for "did A
 * really beat B," since the paired difference's variance is what the shared
 * dice stream actually reduces.
 *
 * Usage: tsx scripts/benchmark.ts <pairCount> <seedOffset> <configA> <configB> [opponent]
 *   configA/configB: 'rollout' | 'network' | 'hybrid', or a JSON object (e.g.
 *     '{"timeBudgetMs":2700}') of MctsConfig field overrides merged onto
 *     DEFAULT_MCTS_CONFIG — for sweeping a single knob without editing code.
 *   opponent: 'heuristic' (default) | 'random' — policy used by the other 3 seats
 *
 * Run several shards in parallel with disjoint seedOffsets (e.g. 0, 1000,
 * 2000, ...) and feed all their stdout logs to aggregate-benchmark.ts.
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

const CONFIGS: Record<string, MctsConfig> = {
  rollout: DEFAULT_MCTS_CONFIG,
  network: { ...DEFAULT_MCTS_CONFIG, leafEval: 'network' },
  hybrid: { ...DEFAULT_MCTS_CONFIG, leafEval: 'hybrid', hybridLambda: 0.5 },
  randomValue: RANDOM_VALUE_MCTS_CONFIG,
};

const OPPONENTS: Record<string, BotPolicy> = {
  heuristic: heuristicPolicy,
  random: randomPolicy,
};

function playGame(seatPolicies: Record<Color, BotPolicy>, diceRng: Rng, decisionRng: Rng): Color | null {
  const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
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

const pairCount = Number(process.argv[2] ?? 25);
const seedOffset = Number(process.argv[3] ?? 0);
const configAName = process.argv[4] ?? 'rollout';
const configBName = process.argv[5] ?? 'network';
const opponentName = process.argv[6] ?? 'heuristic';

function resolveConfig(name: string): MctsConfig {
  if (name.startsWith('{')) return { ...DEFAULT_MCTS_CONFIG, ...JSON.parse(name) };
  const c = CONFIGS[name];
  if (!c) throw new Error(`Unknown config name: ${name}`);
  return c;
}

const configA = resolveConfig(configAName);
const configB = resolveConfig(configBName);
const opponent = OPPONENTS[opponentName];
if (!opponent) throw new Error(`Unknown opponent name: ${opponentName}`);

const policyA: BotPolicy = (s, o, r) => mctsChoose(s, o, r, configA);
const policyB: BotPolicy = (s, o, r) => mctsChoose(s, o, r, configB);

let winsA = 0;
let winsB = 0;
let diffSum = 0;
let diffSqSum = 0;
const start = Date.now();

for (let i = 0; i < pairCount; i++) {
  const seed = seedOffset + i;

  const winnerA = playGame(
    { red: policyA, blue: opponent, yellow: opponent, green: opponent },
    mulberry32(seed),
    mulberry32(seed * 7919 + 1_000_003),
  );
  const winnerB = playGame(
    { red: policyB, blue: opponent, yellow: opponent, green: opponent },
    mulberry32(seed),
    mulberry32(seed * 7919 + 2_000_003),
  );

  const outcomeA = winnerA === 'red' ? 1 : 0;
  const outcomeB = winnerB === 'red' ? 1 : 0;
  if (outcomeA) winsA++;
  if (outcomeB) winsB++;
  const diff = outcomeA - outcomeB;
  diffSum += diff;
  diffSqSum += diff * diff;

  if ((i + 1) % 5 === 0) {
    console.error(
      `[seed ${seedOffset}] pair ${i + 1}/${pairCount} done, elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`,
    );
  }
}

console.log(
  `SHARD_RESULT ${JSON.stringify({
    configA: configAName,
    configB: configBName,
    opponent: opponentName,
    n: pairCount,
    winsA,
    winsB,
    diffSum,
    diffSqSum,
  })}`,
);
