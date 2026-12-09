/**
 * Move-ranking accuracy: does the value net's one-ply scoring (the exact
 * formula value-greedy.ts's makeValueGreedyPolicy uses live, both for the
 * frozen self-play opponents and for leafRolloutPolicy: 'network-greedy')
 * actually pick the BETTER of 2+ legal options at real decision points — not
 * just predict eventual-outcome probability well in aggregate (what
 * analyze-contested-accuracy.ts measures)?
 *
 * For each sampled decision point: scores every option the way the live bot
 * does (one finishRollToCheckpoint('random') draw + a single valueOf call),
 * then separately estimates each option's TRUE win probability via many
 * independent full random-rollout trials to a decisive winner (the
 * ground truth a perfect evaluator would rank by). Reports whether the
 * net's top pick matches the ground-truth top pick, broken down by how
 * close (contested) the ground-truth options actually are — plus the
 * win-probability "regret" of trusting the net's pick over the true best.
 *
 * Usage: tsx scripts/analyze-move-ranking.ts [decisionPoints] [trialsPerOption] [weightsPath] [seed] [scorer]
 *   scorer (default 'net'): 'net' (the value net's one-ply score, as above) |
 *     'heuristic' (evaluateState's one-ply score, heuristic.ts — a control:
 *     does a hand-crafted, non-learned evaluator fare any better at ranking
 *     the SAME decision points, or are these just inherently near-coin-flip
 *     regardless of evaluator?). Decision points are always harvested via
 *     the value-greedy policy regardless of `scorer`, so both runs sample
 *     from the same realistic in-game distribution.
 */
import { readFileSync } from 'fs';
import type { Color, GameState, Placement } from '../src/engine/types';
import { COLORS } from '../src/engine/types';
import { createInitialState } from '../src/engine/game';
import { applyPlacementBookkeeping, applyTurnPlacement, getMoveOptions, settleUntilActionable, startGame } from '../src/engine/turn';
import type { Rng } from '../src/engine/turn';
import { mulberry32 } from '../src/engine/rng';
import { deserializeMlp } from '../src/ai/mlp';
import { makeValueFn, type ValueFn } from '../src/ai/value-net';
import { finishRollToCheckpoint } from '../src/ai/mcts';
import { makeValueGreedyPolicy } from '../src/ai/value-greedy';
import { evaluateState } from '../src/ai/heuristic';

const targetDecisionPoints = Number(process.argv[2] ?? 150);
const trialsPerOption = Number(process.argv[3] ?? 150);
const weightsPath = process.argv[4] ?? 'src/ai/value-net-weights.json';
const seed = Number(process.argv[5] ?? 1);
const scorerName = process.argv[6] ?? 'net';

const mlp = deserializeMlp(readFileSync(weightsPath, 'utf8'));
const valueFn: ValueFn = makeValueFn(mlp);
console.log(`Weights: ${weightsPath} (hiddenSize=${mlp.hiddenSize}${mlp.hiddenSize2 ? `, hiddenSize2=${mlp.hiddenSize2}` : ''})`);
console.log(`Scorer: ${scorerName}`);

const seats = COLORS.map((c) => ({ color: c, controller: 'ai' as const }));
// Decision points are always harvested via the value-greedy policy (not the
// scorer under test) so the 'net' and 'heuristic' runs sample the same kind
// of realistic in-game distribution, for a fair comparison.
const harvestPolicy = makeValueGreedyPolicy(valueFn, 0);

interface DecisionPoint {
  state: GameState;
  options: Placement[];
  mover: Color;
}

function playRandomToWinner(start: GameState, rng: Rng, turnGuard = 4000): Color | null {
  // `start` is a raw post-placement state (applyPlacementBookkeeping only) —
  // not yet settled toward the next actionable decision (it may need a
  // fresh dice roll, or have no legal move with the current dice/bonus).
  // settleUntilActionable resolves that first, consuming rng as needed.
  let state = start.winner ? start : settleUntilActionable(start, rng);
  let guard = 0;
  while (!state.winner && guard < turnGuard) {
    guard++;
    const options = getMoveOptions(state);
    const choice = options[Math.floor(rng() * options.length)];
    state = applyTurnPlacement(state, choice, rng);
  }
  return state.winner;
}

// Harvest real decision points from games where every seat plays the live
// one-ply value-greedy policy (cheap, and exactly the distribution the
// frozen self-play opponents already produce) — cap how many are taken per
// game so the sample spreads across many games instead of clustering in one
// unusually long one.
const MAX_PER_GAME = 5;
const MAX_GAMES = 2000;
const decisionPoints: DecisionPoint[] = [];
const harvestRng = mulberry32(seed * 1000003 + 1);

gameLoop: for (let g = 0; g < MAX_GAMES && decisionPoints.length < targetDecisionPoints; g++) {
  let state = startGame(createInitialState(seats), harvestRng);
  let guard = 0;
  let takenThisGame = 0;
  while (!state.winner && guard < 4000) {
    guard++;
    const options = getMoveOptions(state);
    if (options.length >= 2 && takenThisGame < MAX_PER_GAME) {
      decisionPoints.push({ state, options, mover: options[0].pawn.color });
      takenThisGame++;
      if (decisionPoints.length >= targetDecisionPoints) break gameLoop;
    }
    const choice = harvestPolicy(state, options, harvestRng);
    state = applyTurnPlacement(state, choice, harvestRng);
  }
}

console.log(`Harvested ${decisionPoints.length} decision points (target ${targetDecisionPoints}).`);

function netScore(state: GameState, opt: Placement, mover: Color, rng: Rng): number {
  const after = applyPlacementBookkeeping(state, opt);
  if (after.winner) return after.winner === mover ? 1 : 0;
  return valueFn(finishRollToCheckpoint(after, 'random', rng), mover);
}

// evaluateState doesn't read turnIndex/doubleStreak, so it's safe to score
// the raw post-placement state directly — no finishRollToCheckpoint/rng
// needed (matches how chooseGreedyPlacement uses it live).
function heuristicScore(state: GameState, opt: Placement, mover: Color): number {
  const after = applyPlacementBookkeeping(state, opt);
  if (after.winner) return after.winner === mover ? 1 : 0;
  return evaluateState(after, mover);
}

function scoreOption(state: GameState, opt: Placement, mover: Color, rng: Rng): number {
  return scorerName === 'heuristic' ? heuristicScore(state, opt, mover) : netScore(state, opt, mover, rng);
}

function estimateWinProb(after: GameState, mover: Color, trials: number, rng: Rng): number {
  if (after.winner) return after.winner === mover ? 1 : 0;
  let wins = 0;
  for (let t = 0; t < trials; t++) {
    if (playRandomToWinner(after, rng) === mover) wins++;
  }
  return wins / trials;
}

function argmax(xs: number[]): number {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (xs[i] > xs[best]) best = i;
  return best;
}

const evalRng = mulberry32(seed * 7919 + 2);

// gap bins: how close the top-2 ground-truth options are. Smaller gap =
// more genuinely contested; the net matters most exactly here.
const GAP_EDGES = [0, 0.05, 0.1, 0.2, 1.01];
const binCount = GAP_EDGES.length - 1;
const binTotal = new Array(binCount).fill(0);
const binMatches = new Array(binCount).fill(0);
const binRegretSum = new Array(binCount).fill(0);
const binRandomRegretSum = new Array(binCount).fill(0);

let overallMatches = 0;
let overallRegretSum = 0;
let overallRandomRegretSum = 0;

for (let i = 0; i < decisionPoints.length; i++) {
  const { state, options, mover } = decisionPoints[i];
  const netScores = options.map((opt) => scoreOption(state, opt, mover, evalRng));
  const groundTruths = options.map((opt) => estimateWinProb(applyPlacementBookkeeping(state, opt), mover, trialsPerOption, evalRng));

  const netBestIdx = argmax(netScores);
  const gtBestIdx = argmax(groundTruths);
  const sortedGt = [...groundTruths].sort((a, b) => b - a);
  const gap = sortedGt[0] - (sortedGt[1] ?? sortedGt[0]);

  const match = netBestIdx === gtBestIdx ? 1 : 0;
  const regret = sortedGt[0] - groundTruths[netBestIdx];
  const randomRegret = sortedGt[0] - groundTruths.reduce((a, b) => a + b, 0) / groundTruths.length;

  overallMatches += match;
  overallRegretSum += regret;
  overallRandomRegretSum += randomRegret;

  let bin = binCount - 1;
  for (let b = 0; b < binCount; b++) {
    if (gap >= GAP_EDGES[b] && gap < GAP_EDGES[b + 1]) {
      bin = b;
      break;
    }
  }
  binTotal[bin]++;
  binMatches[bin] += match;
  binRegretSum[bin] += regret;
  binRandomRegretSum[bin] += randomRegret;

  if ((i + 1) % 25 === 0) console.log(`  ...${i + 1}/${decisionPoints.length} decision points evaluated`);
}

const n = decisionPoints.length;
console.log(`\nOverall: top-1 match rate ${((overallMatches / n) * 100).toFixed(1)}% (n=${n})`);
console.log(`Overall: mean regret (net pick) = ${(overallRegretSum / n).toFixed(4)} win-prob`);
console.log(`Overall: mean regret (random pick, for comparison) = ${(overallRandomRegretSum / n).toFixed(4)} win-prob`);

console.log(`\nBy ground-truth gap between top-2 options (smaller = more contested):`);
console.log(`gap range        n    matchRate   netRegret   randomRegret`);
for (let b = 0; b < binCount; b++) {
  const lo = GAP_EDGES[b].toFixed(2);
  const hi = Math.min(GAP_EDGES[b + 1], 1).toFixed(2);
  const count = binTotal[b];
  const matchRate = count > 0 ? ((binMatches[b] / count) * 100).toFixed(1) : 'n/a';
  const netRegret = count > 0 ? (binRegretSum[b] / count).toFixed(4) : 'n/a';
  const randRegret = count > 0 ? (binRandomRegretSum[b] / count).toFixed(4) : 'n/a';
  console.log(`[${lo},${hi})      ${count.toString().padStart(4)}   ${matchRate.toString().padStart(8)}%   ${netRegret.toString().padStart(8)}   ${randRegret.toString().padStart(8)}`);
}
