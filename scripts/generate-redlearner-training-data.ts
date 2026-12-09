/**
 * Asymmetric self-play data generation for the red-learner track: red plays
 * one-ply value-net-greedy (value-greedy.ts, no search at all) reading the
 * LIVE, continually-retrained src/ai/value-net-weights.json, while
 * blue/yellow/green play the same one-ply policy against a FROZEN
 * src/ai/value-net-weights-frozen-opponent.json snapshot (never retrained, a
 * fixed sparring partner across every round). No MCTS anywhere in this
 * script — the arms race is now trained purely on one-ply self-play; MCTS is
 * only reintroduced at the very end, once this loop has plateaued, to wrap
 * the final net for a one-off benchmark against random bots (see
 * ARMS_RACE_HANDOFF.md).
 *
 * No epsilon exploration on either side: both policies are fully
 * deterministic given a state (ties broken uniformly at random), so every
 * game's state diversity comes from dice rolls alone.
 *
 * Every pre-roll checkpoint is recorded, always encoded from RED's
 * perspective (red's label is "did red win this game", which is well-defined
 * regardless of whose turn it actually is at that checkpoint) — deliberately
 * NOT the old 4-perspective-per-checkpoint expansion
 * (generate-training-data.ts/train-value-net.ts), since blue/yellow/green are
 * following a different, static policy here: training red's network on their
 * perspective too would contradict "train only red's network."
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
import { loadValueFn } from './load-value-fn';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';
import type { BotPolicy } from '../src/ai/bots';
import { appendFileSync, writeFileSync } from 'fs';

const positionalArgs = process.argv.slice(2);

interface CheckpointRow {
  players: GameState['players'];
  order: GameState['order'];
  turnIndex: number;
  doubleStreak: number;
  winner: GameState['winner'];
}

const gameCount = Number(positionalArgs[0] ?? 4);
const seedOffset = Number(positionalArgs[1] ?? 0);
const outFile = positionalArgs[2] ?? `scripts/data/redlearner_shard_${seedOffset}.ndjson`;

const liveValueOf = loadValueFn('src/ai/value-net-weights.json');
const frozenValueOf = loadValueFn('src/ai/value-net-weights-frozen-opponent.json');

const redPolicy: BotPolicy = makeValueGreedyPolicy(liveValueOf);
const frozenPolicy: BotPolicy = makeValueGreedyPolicy(frozenValueOf);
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
