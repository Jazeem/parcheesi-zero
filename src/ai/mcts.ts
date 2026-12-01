import type { Color, GameState, Placement } from '../engine/types';
import type { Rng } from '../engine/turn';
import {
  applyPlacementBookkeeping,
  applyTurnPlacement,
  getMoveOptions,
  performRoll,
  settleUntilActionable,
  settleUntilActionableOrRoll,
} from '../engine/turn';
import { currentColor } from '../engine/game';
import { evaluateState, chooseGreedyPlacement } from './heuristic';
import { randomPolicy } from './bots';
import { valueOf } from './value-net';

export interface MctsConfig {
  timeBudgetMs: number;
  maxIterations: number;
  rolloutTurnCap: number;
  explorationConstant: number;
  /** How a leaf (a state where a new dice roll would be needed to continue)
   *  is valued. 'rollout' plays out the rest of the game with
   *  `leafRolloutPolicy` (see `rollout` below). 'network' evaluates the
   *  trained value network directly on the pre-roll state, skipping the roll
   *  draw and rollout entirely — see the branch in `simulate` for why it must
   *  be the pre-roll state specifically. 'hybrid' computes both (the
   *  network's evaluation of the pre-roll state, and the usual rollout from
   *  the roll that follows it) and blends them with `hybridLambda` — see the
   *  branch in `simulate` for why this is the only state shape the network
   *  is applied to even in 'hybrid' mode (it was trained exclusively on
   *  pre-roll states; every state rollout() itself visits mid-roll is a
   *  different, out-of-distribution shape). */
  leafEval: 'rollout' | 'network' | 'hybrid';
  /** Weight on the network's evaluation when leafEval is 'hybrid': value =
   *  hybridLambda * valueOf(preRollState) + (1 - hybridLambda) * rolloutResult.
   *  Unused otherwise. */
  hybridLambda: number;
  /** Which policy picks each move inside rollout()'s own playout loop —
   *  independent of leafEval/rolloutCapEval. 'heuristic' is
   *  chooseGreedyPlacement (unchanged, used by DEFAULT_MCTS_CONFIG — the live
   *  bot). 'random' picks uniformly among legal options (bots.ts's
   *  randomPolicy) — zero hand-crafted logic, used by the from-scratch
   *  value-net bootstrap track (see RANDOM_VALUE_MCTS_CONFIG). */
  leafRolloutPolicy: 'heuristic' | 'random';
  /** How rollout() scores the state it lands on once rolloutTurnCap is hit
   *  without a winner. 'heuristic' (default, byte-identical to today) scores
   *  wherever the cap happens to land, mid-roll or not — evaluateState
   *  doesn't read turnIndex/doubleStreak so this is always safe. 'network' is
   *  NOT safe to apply at an arbitrary mid-roll state: encodeState's
   *  nextMover feature (features.ts) is only correct at the dice-independent
   *  pre-roll checkpoint (doubleStreak>0 ? order[turnIndex] :
   *  order[turnIndex+1] — this formula silently points at the WRONG player on
   *  a non-double mid-roll state). So 'network' instead finishes the current
   *  roll's remaining deterministic decisions (ignoring the cap for a few
   *  extra steps — at most ~5-6, two dice plus any bonus-move chain) via
   *  finishRollToCheckpoint until settleUntilActionableOrRoll reports
   *  needsRoll, THEN forwards valueOf there — the only state shape its
   *  features are valid for. */
  rolloutCapEval: 'heuristic' | 'network';
}

export const DEFAULT_MCTS_CONFIG: MctsConfig = {
  timeBudgetMs: 900,
  maxIterations: 4000,
  // Short on purpose: within the 900ms budget, a 700-turn cap (play to a
  // natural finish) only completes ~170 iterations, because each one plays
  // out ~386 placements on average. Capping much shorter trades "almost
  // always a decisive win/loss" for "almost always the static evaluator's
  // margin, but ~5x more samples" — benchmarked as a large, clean win (84.6%
  // -> 93.3% vs. 3 random bots; see BENCHMARKS.md).
  rolloutTurnCap: 60,
  explorationConstant: 1.1,
  leafEval: 'rollout',
  hybridLambda: 0.5,
  leafRolloutPolicy: 'heuristic',
  rolloutCapEval: 'heuristic',
};

/** From-scratch value-net bootstrap track: no hand-crafted logic anywhere in
 *  the bot's own internals. Rollout plays out purely randomly (same
 *  rolloutTurnCap: 60 horizon as DEFAULT_MCTS_CONFIG), only consulting the
 *  trained value network as a last resort if the game hasn't concluded by
 *  then. See BENCHMARKS.md for round-by-round results. Does not replace
 *  DEFAULT_MCTS_CONFIG (the live bot) unless/until a round of this clearly
 *  beats it. */
export const RANDOM_VALUE_MCTS_CONFIG: MctsConfig = {
  ...DEFAULT_MCTS_CONFIG,
  leafRolloutPolicy: 'random',
  rolloutCapEval: 'network',
};

const HEURISTIC_NORMALIZER = 400;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function pickRolloutMove(s: GameState, options: Placement[], rng: Rng, policy: MctsConfig['leafRolloutPolicy']): Placement {
  return policy === 'random' ? randomPolicy(s, options, rng) : chooseGreedyPlacement(s, options, rng);
}

/** From a state with pending dice/bonus moves still unresolved, plays out the
 *  rest of THIS roll only (via `policy`, no new dice drawn) until the
 *  dice-independent pre-roll checkpoint is reached (or a winner appears).
 *  Exported so it's directly unit-testable without mocks. */
export function finishRollToCheckpoint(start: GameState, policy: MctsConfig['leafRolloutPolicy'], rng: Rng): GameState {
  let s = start;
  let guard = 0;
  while (guard++ < 20) {
    const options = getMoveOptions(s);
    if (options.length === 0) break;
    const chosen = pickRolloutMove(s, options, rng, policy);
    const after = applyPlacementBookkeeping(s, chosen);
    if (after.winner) return after;
    const settled = settleUntilActionableOrRoll(after);
    if (settled.needsRoll) return settled.state;
    s = settled.state;
  }
  return s;
}

/** Plays a state out to completion (or a turn cap) using `policy` for every
 *  seat, and returns a value in [0, 1] from `me`'s perspective. */
function rollout(
  start: GameState,
  me: Color,
  rng: Rng,
  cap: number,
  policy: MctsConfig['leafRolloutPolicy'],
  capEval: MctsConfig['rolloutCapEval'],
): number {
  let s = start;
  let turns = 0;
  while (!s.winner && turns < cap) {
    turns++;
    const options = getMoveOptions(s);
    if (options.length === 0) break; // should not happen; settleUntilActionable guarantees a move
    const chosen = pickRolloutMove(s, options, rng, policy);
    s = applyTurnPlacement(s, chosen, rng);
  }
  if (s.winner === me) return 1;
  if (s.winner) return 0;
  if (capEval === 'network') {
    const checkpoint = finishRollToCheckpoint(s, policy, rng);
    if (checkpoint.winner === me) return 1;
    if (checkpoint.winner) return 0;
    return valueOf(checkpoint, me);
  }
  const margin = evaluateState(s, me);
  return 0.5 + clamp(margin / HEURISTIC_NORMALIZER, -0.5, 0.5);
}

/**
 * A node in the deterministic decision tree for the searching player's
 * current roll. Every edge here — spending a die, a bonus move from a
 * capture/home, etc. — is a choice that player makes with no hidden
 * randomness in between: replaying the same sequence of choices from the
 * same root always reaches the exact same resulting state. That's what lets
 * UCB1 statistics be built up and reused across iterations here, same as the
 * classic single-root bandit this replaces, just carried on for as many of
 * the player's own moves this roll produces as are actually searchable.
 *
 * The tree stops, and control hands off to a real dice draw plus the fast
 * heuristic rollout, the instant settling would require a brand new roll —
 * whether that's an opponent's turn or the same player continuing a double —
 * since a fresh roll is the one place real randomness enters and visits to
 * that edge can no longer share a single set of statistics.
 */
class TreeNode {
  readonly state: GameState;
  readonly options: Placement[];
  readonly visits: number[];
  readonly totals: number[];
  readonly children: (TreeNode | undefined)[];
  visitsTotal = 0;

  constructor(state: GameState, options: Placement[]) {
    this.state = state;
    this.options = options;
    this.visits = new Array(options.length).fill(0);
    this.totals = new Array(options.length).fill(0);
    this.children = new Array(options.length).fill(undefined);
  }
}

function selectIndex(node: TreeNode, explorationConstant: number): number {
  const unvisited = node.visits.findIndex((v) => v === 0);
  if (unvisited !== -1) return unvisited;

  const logTotal = Math.log(node.visitsTotal);
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < node.visits.length; i++) {
    const mean = node.totals[i] / node.visits[i];
    const ucb = mean + explorationConstant * Math.sqrt(logTotal / node.visits[i]);
    if (ucb > bestScore) {
      bestScore = ucb;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Runs one playthrough from `node`: descends the deterministic tree for
 *  `me`'s current roll, and — once the roll's dice/bonus moves are spent and
 *  a new roll would be needed to continue — samples that roll for real via
 *  `rng` and finishes with the heuristic rollout. Returns the simulated
 *  outcome in [0, 1] from `me`'s perspective, after backpropagating it into
 *  this node's (and all descended nodes') bandit statistics. */
function simulate(node: TreeNode, me: Color, rng: Rng, config: MctsConfig): number {
  const idx = selectIndex(node, config.explorationConstant);

  let value: number;
  const existingChild = node.children[idx];
  if (existingChild) {
    value = simulate(existingChild, me, rng, config);
  } else {
    const afterPlacement = applyPlacementBookkeeping(node.state, node.options[idx]);
    if (afterPlacement.winner) {
      value = afterPlacement.winner === me ? 1 : 0;
    } else {
      const settled = settleUntilActionableOrRoll(afterPlacement);
      if (settled.needsRoll) {
        if (config.leafEval === 'network') {
          // Evaluated BEFORE drawing the next roll, deliberately: the network
          // is meant to estimate the expectation over that unresolved roll
          // directly, in one forward pass, instead of needing many sampled
          // rollouts (each drawing its own roll) to average it out. Drawing
          // the roll first and evaluating after would both waste the draw
          // and evaluate a state the network was never trained to see.
          value = valueOf(settled.state, me);
        } else if (config.leafEval === 'hybrid') {
          // Same pre-roll state the 'network' branch above evaluates —
          // the only shape the network was trained on — blended with the
          // usual heuristic rollout from the roll that follows it. Unlike
          // replacing rollout's own internal move choices with the network
          // (every state rollout() visits mid-roll has pending dice/bonus
          // moves, a shape the network has never seen), this applies the
          // network only where it's in-distribution.
          const networkValue = valueOf(settled.state, me);
          const rolled = performRoll(settled.state, rng, settled.streakBase);
          const actionable = settleUntilActionable(rolled, rng);
          const rolloutValue = actionable.winner
            ? actionable.winner === me
              ? 1
              : 0
            : rollout(actionable, me, rng, config.rolloutTurnCap, config.leafRolloutPolicy, config.rolloutCapEval);
          value = config.hybridLambda * networkValue + (1 - config.hybridLambda) * rolloutValue;
        } else {
          const rolled = performRoll(settled.state, rng, settled.streakBase);
          const actionable = settleUntilActionable(rolled, rng);
          value = actionable.winner
            ? actionable.winner === me
              ? 1
              : 0
            : rollout(actionable, me, rng, config.rolloutTurnCap, config.leafRolloutPolicy, config.rolloutCapEval);
        }
      } else {
        const child = new TreeNode(settled.state, getMoveOptions(settled.state));
        node.children[idx] = child;
        value = simulate(child, me, rng, config);
      }
    }
  }

  node.visits[idx]++;
  node.totals[idx] += value;
  node.visitsTotal++;
  return value;
}

/**
 * Monte Carlo search over the current roll's real decision tree, falling
 * back to a fast heuristic policy for everything beyond it (the rest of the
 * game, including every future roll of `me`'s own). This is the engine's
 * strongest bot ("superhuman" relative to casual/intermediate human play):
 * it never misreads capture odds, always finds forced moves, searches the
 * full consequences of how it spends both dice (and any bonus moves they
 * chain into) this roll instead of deciding them one at a time, and bases
 * its choice on simulated outcomes rather than a one-shot snapshot evaluation.
 */
export function mctsChoose(
  state: GameState,
  options: Placement[],
  rng: Rng,
  config: MctsConfig = DEFAULT_MCTS_CONFIG,
): Placement {
  if (options.length === 1) return options[0];

  const me = currentColor(state);
  const root = new TreeNode(state, options);

  const deadline = performance.now() + config.timeBudgetMs;
  let iterations = 0;
  while (iterations < config.maxIterations && performance.now() < deadline) {
    simulate(root, me, rng, config);
    iterations++;
  }

  let bestIdx = 0;
  let bestMean = -Infinity;
  for (let i = 0; i < root.options.length; i++) {
    const mean = root.visits[i] === 0 ? -Infinity : root.totals[i] / root.visits[i];
    if (mean > bestMean) {
      bestMean = mean;
      bestIdx = i;
    }
  }
  return root.options[bestIdx];
}
