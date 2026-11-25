# AI Benchmark Log

Tracks self-play results for the AI as its search/evaluation evolves. Each
entry is a reproducible-enough snapshot: architecture, opponent, sample size,
and the resulting win rate. Goal: 99% win rate vs. random-move bots.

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
| 2026-11-25 | Same multi-ply tree, `rolloutTurnCap: 60` (down from 700) — ~890 iterations fit in 900ms instead of ~172, trading "almost always a decisive win/loss" for "almost always the static evaluator's margin, but 5x more samples" | 3 random bots | 104 (8-way parallel) | **93.3%** | Large, clean improvement — per-shard range tightened to 84.6%-100% (vs. 53.8%-100% before). Confirms iteration throughput (not search depth) was the binding constraint. Candidate to become the new default; not yet tested vs. heuristic bots or at even shorter caps. |
