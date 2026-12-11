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
import { valueOf, type ValueFn } from './value-net';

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
   *  value-net bootstrap track (see RANDOM_VALUE_MCTS_CONFIG). 'network-greedy'
   *  picks the one-ply option `config.valueFn` scores highest (same logic as
   *  value-greedy.ts's makeValueGreedyPolicy, inlined here so rollout() can
   *  thread its own `valueFn` through) — still zero hand-crafted heuristic
   *  logic, but trades 'random'`s rollout variance for trajectories that look
   *  like actual play, at the cost of one `valueFn` call per legal option at
   *  every rollout step instead of O(1). */
  leafRolloutPolicy: 'heuristic' | 'random' | 'network-greedy';
  /** Only used when leafRolloutPolicy is 'network-greedy': with this
   *  probability, picks a uniformly random legal option at a rollout step
   *  instead of the greedy-best one. 'network-greedy' is otherwise pure
   *  argmax (ties broken randomly, but a continuous-valued net essentially
   *  never ties) — so without this, every rollout iteration that reaches the
   *  same leaf state picks the IDENTICAL move sequence every time; the only
   *  remaining variation across iterations is the real dice rolls
   *  encountered along the way, not the move choices themselves. That's a
   *  real loss of the trajectory diversity MCTS's backprop averaging relies
   *  on (contrast with 'random', where every iteration samples a genuinely
   *  different 60-move continuation). 0 for every other policy/config. */
  rolloutEpsilon: number;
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
  /** Which value function `rolloutCapEval`/`leafEval`'s 'network' paths call.
   *  Defaults to the LIVE, continually-retrained `valueOf` (`value-net.ts`) —
   *  what every existing config implicitly used before this field existed.
   *  Overriding it (e.g. to a frozen opponent's own `loadValueFn` snapshot)
   *  lets a caller run full MCTS search against a value function other than
   *  the live one, independent of whichever process's `value-net-weights.json`
   *  happens to be on disk — see generate-redlearner-training-data.ts's
   *  frozen-opponent-via-full-MCTS variant. */
  valueFn: ValueFn;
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
  valueFn: valueOf,
  rolloutEpsilon: 0,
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

/** The live browser bot as of 2026-12-11: search that scores every leaf with
 *  the value net directly (no random playout), paired with the 64-hidden-unit
 *  net in value-net-weights.json. That pairing beat the old 313-feature round 2
 *  running RANDOM_VALUE_MCTS_CONFIG 235/384 (61.2%) same-table. Only use it
 *  with a strong net: the old 313-feature net with network leaves won just
 *  20.8% against itself with random rollouts. See BENCHMARKS.md. */
export const NETWORK_LEAF_MCTS_CONFIG: MctsConfig = {
  ...RANDOM_VALUE_MCTS_CONFIG,
  leafEval: 'network',
};

/** Same as RANDOM_VALUE_MCTS_CONFIG, except rollout() picks each rollout move
 *  via one-ply value-net-greedy scoring instead of uniformly at random — an
 *  experiment in trading rollout variance for realism without reintroducing
 *  any hand-crafted heuristic. Not wired into DEFAULT_MCTS_CONFIG/worker.ts
 *  (the live bot) or generate-redlearner-training-data.ts's self-play unless
 *  a round of this is confirmed to beat the plain-random-rollout baseline —
 *  see BENCHMARKS.md. */
export const NETWORK_GREEDY_ROLLOUT_MCTS_CONFIG: MctsConfig = {
  ...RANDOM_VALUE_MCTS_CONFIG,
  leafRolloutPolicy: 'network-greedy',
  // rolloutEpsilon: 0 (inherited) for the first round — betting that real
  // dice variance alone gives enough rollout trajectory diversity; epsilon
  // is there (see its doc comment) as a lever to revisit if this plateaus.
};

const HEURISTIC_NORMALIZER = 400;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function pickRolloutMove(
  s: GameState,
  options: Placement[],
  rng: Rng,
  policy: MctsConfig['leafRolloutPolicy'],
  valueFn: ValueFn = valueOf,
  epsilon = 0,
): Placement {
  if (policy === 'random') return randomPolicy(s, options, rng);
  if (policy === 'heuristic') return chooseGreedyPlacement(s, options, rng);

  // 'network-greedy': one-ply, no further search — same logic as
  // value-greedy.ts's makeValueGreedyPolicy, inlined so it can use this
  // rollout's own `valueFn` instead of a separately-constructed closure.
  if (epsilon > 0 && rng() < epsilon) return randomPolicy(s, options, rng);
  const mover = options[0].pawn.color;
  let best: Placement[] = [];
  let bestScore = -Infinity;
  for (const opt of options) {
    const after = applyPlacementBookkeeping(s, opt);
    const score = after.winner
      ? after.winner === mover
        ? 1
        : 0
      : valueFn(finishRollToCheckpoint(after, 'random', rng), mover);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = [opt];
    } else if (Math.abs(score - bestScore) <= 1e-9) {
      best.push(opt);
    }
  }
  return best[Math.floor(rng() * best.length)];
}

/** From a state with pending dice/bonus moves still unresolved, plays out the
 *  rest of THIS roll only (via `policy`, no new dice drawn) until the
 *  dice-independent pre-roll checkpoint is reached (or a winner appears).
 *  Exported so it's directly unit-testable without mocks. */
export function finishRollToCheckpoint(
  start: GameState,
  policy: MctsConfig['leafRolloutPolicy'],
  rng: Rng,
  valueFn: ValueFn = valueOf,
  epsilon = 0,
): GameState {
  let s = start;
  let guard = 0;
  while (guard++ < 20) {
    const options = getMoveOptions(s);
    if (options.length === 0) break;
    const chosen = pickRolloutMove(s, options, rng, policy, valueFn, epsilon);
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
  valueFn: ValueFn,
  epsilon = 0,
): number {
  let s = start;
  let turns = 0;
  while (!s.winner && turns < cap) {
    turns++;
    const options = getMoveOptions(s);
    if (options.length === 0) break; // should not happen; settleUntilActionable guarantees a move
    const chosen = pickRolloutMove(s, options, rng, policy, valueFn, epsilon);
    s = applyTurnPlacement(s, chosen, rng);
  }
  if (s.winner === me) return 1;
  if (s.winner) return 0;
  if (capEval === 'network') {
    const checkpoint = finishRollToCheckpoint(s, policy, rng, valueFn, epsilon);
    if (checkpoint.winner === me) return 1;
    if (checkpoint.winner) return 0;
    return valueFn(checkpoint, me);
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
          value = config.valueFn(settled.state, me);
        } else if (config.leafEval === 'hybrid') {
          // Same pre-roll state the 'network' branch above evaluates —
          // the only shape the network was trained on — blended with the
          // usual heuristic rollout from the roll that follows it. Unlike
          // replacing rollout's own internal move choices with the network
          // (every state rollout() visits mid-roll has pending dice/bonus
          // moves, a shape the network has never seen), this applies the
          // network only where it's in-distribution.
          const networkValue = config.valueFn(settled.state, me);
          const rolled = performRoll(settled.state, rng, settled.streakBase);
          const actionable = settleUntilActionable(rolled, rng);
          const rolloutValue = actionable.winner
            ? actionable.winner === me
              ? 1
              : 0
            : rollout(actionable, me, rng, config.rolloutTurnCap, config.leafRolloutPolicy, config.rolloutCapEval, config.valueFn, config.rolloutEpsilon);
          value = config.hybridLambda * networkValue + (1 - config.hybridLambda) * rolloutValue;
        } else {
          const rolled = performRoll(settled.state, rng, settled.streakBase);
          const actionable = settleUntilActionable(rolled, rng);
          value = actionable.winner
            ? actionable.winner === me
              ? 1
              : 0
            : rollout(actionable, me, rng, config.rolloutTurnCap, config.leafRolloutPolicy, config.rolloutCapEval, config.valueFn, config.rolloutEpsilon);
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

export interface MctsChoice {
  placement: Placement;
  /** The root's backed-up mean value for the chosen action, from `me`'s
   *  perspective — the search's own estimate of this decision's value,
   *  already averaging many simulated continuations, as opposed to a single
   *  game's eventual (high-variance) outcome. `undefined` when `options`
   *  had only one entry (a forced move — no search was performed, so there's
   *  no backed-up value to report). See generate-redlearner-training-data-
   *  searchvalue.ts, which records this alongside each self-play checkpoint
   *  as a richer, already-searched training signal. */
  value: number | undefined;
}

function mctsSearch(state: GameState, options: Placement[], rng: Rng, config: MctsConfig): MctsChoice {
  if (options.length === 1) return { placement: options[0], value: undefined };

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
  return { placement: root.options[bestIdx], value: bestMean };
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
  return mctsSearch(state, options, rng, config).placement;
}

/** Same search as `mctsChoose`, but also returns the root's backed-up value
 *  estimate for the chosen action — see `MctsChoice`. */
export function mctsChooseWithValue(
  state: GameState,
  options: Placement[],
  rng: Rng,
  config: MctsConfig = DEFAULT_MCTS_CONFIG,
): MctsChoice {
  return mctsSearch(state, options, rng, config);
}
