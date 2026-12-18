/**
 * A stable, model-free yardstick: win rate of one bot (red) vs. 3 random
 * bots. Every entry on BENCHMARKS.md's "progress ladder" uses this exact
 * methodology and seeds, so the numbers are comparable across eras.
 *
 * Usage: tsx scripts/benchmark-vs-random.ts <gameCount> <seedOffset> [weightsPath] [mode]
 *   weightsPath: default src/ai/value-net-weights.json (the live net).
 *   mode: optional JSON override of the live search (scripts/search-policy.ts),
 *     or 'random' to measure a random bot as a same-sample-size baseline.
 */
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import type { Color } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import type { BotPolicy } from '../src/ai/bots';
import { randomPolicy } from '../src/ai/bots';
import { searchPolicy } from './search-policy';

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
const weightsPath = process.argv[4] ?? 'src/ai/value-net-weights.json';
const mode = process.argv[5];
const policy = mode === 'random' ? randomPolicy : searchPolicy(weightsPath, mode);
const opponent = randomPolicy;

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

console.log(`SHARD_RESULT ${JSON.stringify({ weightsPath, mode: mode ?? 'live', seedOffset, n: gameCount, wins, noWinner })}`);
