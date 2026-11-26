/**
 * Self-play data generation for the value network: all 4 seats play the
 * current best bot against itself, and every "checkpoint" — the state right
 * after a color's full roll (all dice + any bonus-move chain) has resolved,
 * before the next roll is drawn (see settleUntilActionableOrRoll in
 * engine/turn.ts) — is written out as a line of NDJSON, labeled later at
 * training time with the game's eventual winner.
 *
 * applyTurnPlacement can't be used here: it bundles the next roll in and
 * never exposes the pre-roll checkpoint state. So this drives the engine's
 * lower-level primitives directly, one decision at a time, exactly mirroring
 * what mcts.ts's `simulate()` does at its own leaf.
 *
 * Usage: tsx scripts/generate-training-data.ts <gameCount> <seedOffset> <outFile> [leafEval] [explorationEpsilon]
 *
 * `leafEval` ('rollout' | 'network', default 'rollout') selects which bot
 * plays all 4 seats. 'rollout' is the heuristic-dependent bot (the only
 * option available before a value network exists — every self-play loop
 * needs *some* way to generate its first round of data). 'network' uses the
 * currently-trained value network instead, with zero heuristic involvement
 * anywhere in its own decision-making (see mcts.ts's `simulate` — the
 * heuristic's `rollout`/`chooseGreedyPlacement` are only ever called on the
 * 'rollout' path) — this is what a genuine next self-play round (bootstrapping
 * off the network's own play instead of the heuristic) should use.
 *
 * `explorationEpsilon` (default 0, i.e. off) makes each decision with more
 * than one option use a uniformly random legal move instead of the search's
 * own choice with this probability. This exists ONLY for self-play diversity,
 * never for actual play/benchmarking: `leafEval: 'network'`'s move choice is
 * fully deterministic (no rollout noise, no policy-prior randomness to
 * perturb), so two network-driven seats playing each other repeat very
 * similar lines game after game (only the dice differ) — round 2 of the
 * self-play loop confirmed this collapses training diversity and made the
 * network measurably worse (see BENCHMARKS.md). Epsilon-greedy exploration
 * is the simplest fix: it's what Monte Carlo control methods have used for
 * exploration since long before AlphaZero's Dirichlet-noise/temperature
 * approach (which needs a policy network's prior to perturb — this project
 * doesn't have one), and directly addresses the diagnosed problem — lack of
 * state diversity in the training distribution — without touching mcts.ts
 * or the bot used for real gameplay.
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
import { mctsChoose, DEFAULT_MCTS_CONFIG } from '../src/ai/mcts';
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
const outFile = process.argv[4] ?? `scripts/data/shard_${seedOffset}.ndjson`;
const leafEval = (process.argv[5] ?? 'rollout') as 'rollout' | 'network';
const explorationEpsilon = Number(process.argv[6] ?? 0);
const config = { ...DEFAULT_MCTS_CONFIG, leafEval };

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
    const options = getMoveOptions(state);
    const explore = options.length > 1 && rng() < explorationEpsilon;
    const placement = explore ? options[Math.floor(rng() * options.length)] : mctsChoose(state, options, rng, config);
    const afterPlacement = applyPlacementBookkeeping(state, placement);

    if (afterPlacement.winner) {
      state = afterPlacement;
      break;
    }

    const settled = settleUntilActionableOrRoll(afterPlacement);
    if (!settled.needsRoll) {
      // Same player, another decision pending this same roll (second die, a
      // bonus move) — loop straight back for another mctsChoose call, same
      // as a real game would (see app.ts's maybeRunAiTurn).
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

console.log(`SHARD_DONE ${JSON.stringify({ seedOffset, gameCount, leafEval, explorationEpsilon, totalCheckpoints, outFile })}`);
