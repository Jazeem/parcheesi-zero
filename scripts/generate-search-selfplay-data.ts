/**
 * Self-play data for the arms-race loop: every seat plays the live bot's
 * search (scripts/search-policy.ts) on one value net. Rows are pre-roll
 * checkpoints plus the game's winner; scripts/label-search-values.ts adds
 * search-value labels and scripts/train-value-net.ts trains on them.
 *
 * All four seats use the same net and policy, so train-value-net.ts's
 * 4-perspective labels are valid.
 *
 * Usage: tsx scripts/generate-search-selfplay-data.ts <gameCount> <seedOffset> <outFile> [weightsPath] [mode]
 *   mode: optional JSON override of the live search, e.g. '{"rollouts":null}'
 *   for faster games without the rollout tie-breaker.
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
import { searchPolicy } from './search-policy';
import { appendFileSync, writeFileSync } from 'fs';

const [countArg, offsetArg, outArg, weightsArg, modeArg] = process.argv.slice(2);
const gameCount = Number(countArg ?? 4);
const seedOffset = Number(offsetArg ?? 0);
const outFile = outArg ?? `scripts/data/search_selfplay_${seedOffset}.ndjson`;
const choose = searchPolicy(weightsArg ?? 'src/ai/value-net-weights.json', modeArg);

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
