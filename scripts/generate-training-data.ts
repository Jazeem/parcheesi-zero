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
 * Usage: tsx scripts/generate-training-data.ts <gameCount> <seedOffset> <outFile> [mode] [explorationEpsilon]
 *
 * `mode` (default 'rollout') selects what plays all 4 seats:
 *   - 'random': no search at all — every decision picks uniformly among
 *     legal options (bots.ts's randomPolicy). Zero hand-crafted logic
 *     anywhere, zero search budget needed — this is round 0 of the
 *     from-scratch value-net bootstrap (see RANDOM_VALUE_MCTS_CONFIG in
 *     mcts.ts): the first round of training data has to come from
 *     *something*, and this is the "no injected knowledge at all" option.
 *   - 'value-greedy': no MCTS either, but not random — one-ply greedy on the
 *     LIVE value-net.ts valueOf (value-greedy.ts's makeValueGreedyPolicy,
 *     the exact same no-search evaluator used as the frozen opponent in the
 *     red-learner track). Orders of magnitude cheaper per game than any MCTS
 *     mode (no tree search iterations at all, just one forward pass per
 *     candidate option), which is the point: after MCTS-based retraining
 *     plateaued across a dozen+ variants (see BENCHMARKS.md's round-3 arc),
 *     this tests whether a MUCH larger volume of cheap, on-policy self-play
 *     — not a smarter generation policy — can still push the value net
 *     itself further, independent of search. `explorationEpsilon` is passed
 *     straight through as this policy's own `epsilon` param instead of the
 *     outer random-override branch below (same effect, applied in a
 *     different place) — deterministic one-ply play would otherwise collapse
 *     self-play diversity exactly as documented below for 'network'.
 *   - 'rollout' | 'network' | 'hybrid': named MctsConfig presets (same
 *     meaning as benchmark.ts's CONFIGS), run through mctsChoose.
 *   - a raw JSON MctsConfig override (e.g.
 *     '{"leafRolloutPolicy":"random","rolloutCapEval":"network"}'), merged
 *     onto DEFAULT_MCTS_CONFIG and run through mctsChoose — this is what
 *     round 1+ of the from-scratch bootstrap uses, self-playing with the
 *     current best bot instead of the original heuristic.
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
import { mctsChoose, DEFAULT_MCTS_CONFIG, type MctsConfig } from '../src/ai/mcts';
import { randomPolicy } from '../src/ai/bots';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';
import { valueOf } from '../src/ai/value-net';
import { appendFileSync, writeFileSync } from 'fs';

const CONFIGS: Record<string, MctsConfig> = {
  rollout: DEFAULT_MCTS_CONFIG,
  network: { ...DEFAULT_MCTS_CONFIG, leafEval: 'network' },
  hybrid: { ...DEFAULT_MCTS_CONFIG, leafEval: 'hybrid', hybridLambda: 0.5 },
};

function resolveConfig(name: string): MctsConfig {
  if (name.startsWith('{')) return { ...DEFAULT_MCTS_CONFIG, ...JSON.parse(name) };
  const c = CONFIGS[name];
  if (!c) throw new Error(`Unknown mode: ${name}`);
  return c;
}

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
const mode = process.argv[5] ?? 'rollout';
const explorationEpsilon = Number(process.argv[6] ?? 0);
const isRandomMode = mode === 'random';
const isValueGreedyMode = mode === 'value-greedy';
const config = isRandomMode || isValueGreedyMode ? null : resolveConfig(mode);
const valueGreedyPolicy = isValueGreedyMode ? makeValueGreedyPolicy(valueOf, explorationEpsilon) : null;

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
    let placement;
    if (isRandomMode) {
      // No search at all, no exploration-epsilon logic needed — every
      // decision is already uniformly random.
      placement = randomPolicy(state, options, rng);
    } else if (isValueGreedyMode) {
      // valueGreedyPolicy already applies explorationEpsilon itself (its own
      // `epsilon` param) — no separate explore/exploit branch needed here.
      placement = valueGreedyPolicy!(state, options, rng);
    } else {
      const explore = options.length > 1 && rng() < explorationEpsilon;
      placement = explore ? options[Math.floor(rng() * options.length)] : mctsChoose(state, options, rng, config!);
    }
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

console.log(`SHARD_DONE ${JSON.stringify({ seedOffset, gameCount, mode, explorationEpsilon, totalCheckpoints, outFile })}`);
