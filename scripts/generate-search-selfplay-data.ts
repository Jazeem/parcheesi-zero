/**
 * Self-play data where every seat plays the LIVE bot's decision procedure:
 * MCTS with network-leaf evaluation (NETWORK_LEAF_MCTS_CONFIG) on one value
 * net. Contrast with generate-redlearner-training-data.ts, whose games are
 * played one-ply (no search) — that data stopped improving the 64-unit
 * champion (2026-12-11 round 1, see ARMS_RACE_HANDOFF.md), presumably because
 * the bot that actually plays searches and so plays better than the games it
 * learns from.
 *
 * All four seats use the same net and policy, so train-value-net.ts's
 * 4-perspective labels are valid. Output rows match the red-learner format
 * (pre-roll checkpoints + the game's winner), so train-value-net.ts reads
 * them unchanged.
 *
 * Usage: tsx scripts/generate-search-selfplay-data.ts <gameCount> <seedOffset> <outFile> [weightsPath]
 * Env: MAX_ITERS overrides maxIterations (default: the live bot's 4000).
 *      ALGO=expectimax plays every seat with expectimaxChoose instead (BEAM, default 6).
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
import type { GameState } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { mulberry32 } from '../src/engine/rng';
import { loadValueFn } from './load-value-fn';
import { mctsChoose, NETWORK_LEAF_MCTS_CONFIG, type MctsConfig } from '../src/ai/mcts';
import { expectimaxChoose } from '../src/ai/expectimax';
import { appendFileSync, writeFileSync } from 'fs';

const [countArg, offsetArg, outArg, weightsArg] = process.argv.slice(2);
const gameCount = Number(countArg ?? 4);
const seedOffset = Number(offsetArg ?? 0);
const outFile = outArg ?? `scripts/data/search_selfplay_${seedOffset}.ndjson`;
const weightsPath = weightsArg ?? 'src/ai/value-net-weights.json';

const config: MctsConfig = {
  ...NETWORK_LEAF_MCTS_CONFIG,
  valueFn: loadValueFn(weightsPath),
  ...(process.env.MAX_ITERS ? { maxIterations: Number(process.env.MAX_ITERS) } : {}),
};

const xcfg = { valueFn: config.valueFn, beam: Number(process.env.BEAM ?? 6), maxLeaves: 2000, blend: 1 };
const choose = (st: GameState, opts: ReturnType<typeof getMoveOptions>, r: () => number) =>
  process.env.ALGO === 'expectimax' ? expectimaxChoose(st, opts, xcfg) : mctsChoose(st, opts, r, config);

const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
writeFileSync(outFile, '');

let totalCheckpoints = 0;
const start = Date.now();

for (let g = 0; g < gameCount; g++) {
  const rng = mulberry32(seedOffset * 1_000_000 + g * 7919 + 1);
  let state = startGame(createInitialState(seats), rng);
  const checkpoints: Pick<GameState, 'players' | 'order' | 'turnIndex' | 'doubleStreak'>[] = [];
  let guard = 0;

  while (!state.winner && guard < 8000) {
    guard++;
    const options = getMoveOptions(state);
    const placement = choose(state, options, rng);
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
  appendFileSync(outFile, checkpoints.map((c) => JSON.stringify({ ...c, winner })).join('\n') + '\n');
  totalCheckpoints += checkpoints.length;
  console.log(
    `game ${g + 1}/${gameCount}: winner=${winner ?? 'none'} checkpoints=${checkpoints.length} elapsed=${((Date.now() - start) / 1000).toFixed(0)}s`,
  );
}

console.log(`SHARD_DONE ${JSON.stringify({ seedOffset, gameCount, totalCheckpoints, outFile })}`);
