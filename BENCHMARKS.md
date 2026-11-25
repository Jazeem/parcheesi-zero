# AI Benchmark Log

Tracks self-play results for the AI as its search/evaluation evolves. Each
entry is a reproducible-enough snapshot: architecture, opponent, sample size,
and the resulting win rate.

Real goal: a bot that rarely loses to a skilled human (the user). Random-bot
win rate was an early, cheap-to-automate proxy/starting point — not the
target — since random bots blunder far more than any competent player would.
The 3-heuristic-bot benchmark is a much closer proxy and is what's actually
being optimized against now.

Methodology notes:
- Games are run headless (no UI), one full game per simulated match, with a
  seeded PRNG per game for reproducibility.
- "Win rate" is the AI seat's win share out of total completed games.
- Larger samples are parallelized across CPU cores (one shard per core) and
  aggregated; small samples (<30 games) are noted as low-confidence.

| Date       | Architecture                                   | Opponents        | Games | Win rate | Notes |
|------------|-------------------------------------------------|-------------------|-------|----------|-------|
| 2026-11-25 | Flat root-bandit MCTS (UCB1 over root options only, heuristic-policy rollout to completion), `timeBudgetMs: 900`, `maxIterations: 4000` | 3 random bots | 104 (8-way parallel) | 84.6% | Per-shard variance 53.8%-100%. Baseline before multi-ply tree rewrite. |
| 2026-11-25 | Same as above | 3 heuristic bots | 15 | 33.3% | Small sample, noisy — not yet rerun at scale. |
| 2026-11-25 | Multi-ply deterministic MCTS tree (searches every same-roll decision — which die, bonus moves — via real UCB1 instead of one-shot greedy; falls back to heuristic rollout only once a new dice roll is needed), same `timeBudgetMs: 900`/`maxIterations: 4000` | 3 random bots | 104 (8-way parallel) | 76.0% | Lower than the 84.6% flat-bandit baseline, same budget, but likely just sampling noise rather than a real regression: instrumented both implementations on the same position and they complete almost identical iteration counts in 900ms (171 vs 172) — tree-recursion overhead isn't the explanation. The real bottleneck in both: each iteration plays a full rollout averaging ~386 placements to a natural finish, which is why only ~172 iterations fit in the budget at all. Next step: a much shorter rollout cap (more, cheaper samples instead of fewer, longer ones) — currently being benchmarked. |
| 2026-11-25 | Same multi-ply tree, `rolloutTurnCap: 60` (down from 700) — ~890 iterations fit in 900ms instead of ~172, trading "almost always a decisive win/loss" for "almost always the static evaluator's margin, but 5x more samples" | 3 random bots | 104 (8-way parallel) | **93.3%** | Large, clean improvement — per-shard range tightened to 84.6%-100% (vs. 53.8%-100% before). Confirms iteration throughput (not search depth) was the binding constraint. Adopted as the new default (`DEFAULT_MCTS_CONFIG`). |
| 2026-11-25 | Same (`rolloutTurnCap: 60`, current default) | 3 heuristic bots | 104 (8-way parallel) | 44.2% | Up from the noisy 33.3%/15-game figure, but this is the metric that actually matters (heuristic bots are a much closer proxy for competent play than random bots) — 44.2% in a 4-player field (25% = chance) shows real but limited edge. Motivated the decision to pursue a neural-network value function instead of further hand-tuning the heuristic (see the value-network plan). |
| 2026-11-25 | Same tree/search, `leafEval: 'network'` — a small MLP (133 inputs, 32 hidden, 1 sigmoid output) trained once via supervised learning on 65,984 checkpoints from 480 self-play games (all 4 seats on the `'rollout'` bot), replacing the rollout at each leaf with a single forward pass. Best checkpoint by validation loss: epoch 8, val loss 0.4197 (empirical class-prior baseline: 0.5623) — real signal, but a modest fit. Same `timeBudgetMs`/`maxIterations`, though `'network'` only ever uses ~28ms of the 900ms budget (hits `maxIterations:4000` almost instantly since leaf values are now deterministic, so revisiting an already-evaluated leaf buys nothing — unlike `'rollout'`, which needed the noisy-sample averaging). | 3 random bots | 104 (8-way parallel) | 88.5% | **Worse than the 93.3% `'rollout'` baseline.** |
| 2026-11-25 | Same as above | 3 heuristic bots | 104 (8-way parallel) | **31.7%** | **Worse than the 44.2% `'rollout'` baseline — the metric that actually matters.** Per the pre-committed decision criteria, `leafEval` stays `'rollout'` as the default; this bootstrap round's network is not adopted. Likely explanation: a single small-MLP supervised round trained on the current bot's own (imperfect) self-play isn't yet as accurate a position evaluator as actually playing out 60 real turns with the heuristic policy — the rollout, despite being "dumber," empirically simulates the specific resulting position rather than generalizing from a limited dataset/model. Confirms this was correctly scoped as a validation-of-pipeline round, not the final answer; a real improvement likely needs either a genuinely iterative (AlphaZero-style) self-play loop, substantially more/better training data, or a larger model — not pursued yet, pending a decision on whether that investment is worthwhile. |
