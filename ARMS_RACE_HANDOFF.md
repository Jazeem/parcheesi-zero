# 326-feature value net: training plan

Written because an earlier chat session on this got long/compacted and started
making real mistakes (wrong LR for a warm-started retrain, misread a baseline)
— this file is the durable source of truth, independent of any chat window.

**No MCTS anywhere in this loop.** Both self-play generation and evaluation
are pure one-ply (no tree search at all, just a single forward pass per
candidate move) — the whole training process, start to finish, is a
no-search value-net arms race. MCTS is reintroduced exactly once, at the very
end, after this loop has plateaued (see step 5) — purely to wrap the final
net for a one-off benchmark against random bots.

## How to train the 326-feature network, from scratch

0. **Bootstrap (round 0)**: `tsx scripts/train-red-value-net.ts
   scripts/data/random4p_round1 32 40 0.05 outcome 0.8 0 0.5 --fresh` — trains
   from `scripts/data/random4p_round1/` (4,000 games of pure 4-random-player
   self-play, 627,871 checkpoints, zero hand-crafted logic anywhere).
   `--fresh` forces a random re-init (required here, and whenever
   `FEATURE_COUNT` has changed since the last saved net).
1. **Generate self-play**: `tsx scripts/generate-redlearner-training-data.ts
   <gameCount> <seedOffset> <outFile>` — red plays live `value-net-weights.json`
   one-ply (`value-greedy.ts`, no search, no epsilon exploration — fully
   deterministic given a state, ties broken uniformly at random; game-to-game
   diversity comes from dice rolls alone); the 3 opponents play frozen
   `value-net-weights-frozen-opponent.json` the same way. Run as 8 parallel
   shards for wall-clock, fresh never-before-used seed offsets each round
   (reusing seeds was a documented past mistake — see BENCHMARKS.md's
   2026-11-26 round-8 entry). No MCTS — this should be fast (a single forward
   pass per decision instead of a 900ms search budget).
2. **Retrain**: `tsx scripts/train-red-value-net.ts <dataDir> 32 40 0.01` —
   warm-starts automatically from the existing `value-net-weights.json` (shape
   matches, so no `--fresh` needed) and writes back in place.
   **IMPORTANT LESSON (hit twice in this project now, do not repeat a third
   time): use `learningRate=0.01` for every warm-started retrain round, NOT
   the default 0.05.** 0.05 is correct ONLY for the from-scratch bootstrap
   (`--fresh`, step 0). For fine-tuning an already-converged net on a modest
   (~200-500 game) per-round batch, 0.05 reliably overfits/diverges (val loss
   exploding well past the empirical-prior baseline while train loss keeps
   dropping) — this exact failure mode is independently documented in
   BENCHMARKS.md's 2026-12-01 "Round 3 retries" entry. Treat this as settled,
   not something to re-discover.
3. **Evaluate each round, one-ply**: `tsx scripts/benchmark-redlearner-oneply.ts
   <gameCount> <seedOffset>` — pits the live net (one-ply) against 3 copies of
   the frozen net (one-ply). **Criterion: a statistically significant win
   rate above 25%** (the symmetric 4-player chance floor), not 50%. Compute
   `z = (winRate - 0.25) / sqrt(0.25*0.75/n)` and require z to clear ~1.96
   (p<0.05) — e.g. at n=800 that's a win rate of roughly 28% or higher. Don't
   promote on a single favorable sample at the edge of significance; prefer a
   second confirming run, consistent with this project's own established
   practice (see BENCHMARKS.md's repeated "promising small sample, didn't
   replicate at scale" lesson throughout the log).
4. Repeat steps 1-3, promoting forward each round that clears the step-3
   criterion (significantly above 25%) with a real margin, confirmed by a
   second run rather than a single favorable sample. Log every round
   (promoted or not, including regressions) to BENCHMARKS.md in the existing
   format.

   **If a round doesn't clear the criterion**: don't promote it (leave
   `value-net-weights.json`/`-frozen-opponent.json` at the previous round's
   net) and don't stop yet — retry once from that same starting net, but with
   a meaningfully LARGER self-play batch (e.g. 2-3x the round's normal game
   count, fresh seed offsets), not just another same-size sample. A single
   non-improving round can be noise from too small a batch, and redrawing
   another same-size sample doesn't address that — more games directly
   increases statistical power. This matches BENCHMARKS.md's 2026-12-01
   "Round 3 retries" entry, where escalating to a 6x-larger batch (1,504 vs.
   ~400 games) is what finally produced a cleanly-generalizing net after
   smaller retries stayed ambiguous. If this larger retry *also* fails to
   clear significance, escalate once more with another 2-3x-larger batch (now
   roughly 4-9x the original round's game count) before concluding anything —
   only once THAT attempt also fails to clear significance is it the plateau
   signal: stop the loop and move to step 5.
5. **Only once the loop has plateaued**: wrap the final net in MCTS
   (`RANDOM_VALUE_MCTS_CONFIG`, random rollout + network cap-eval — the same
   mechanism this project has used for search throughout, just never during
   training in this plan) and run `scripts/benchmark-vs-random.ts` against 3
   random bots. Target: **160/160** — a clean sweep. See the historical
   numbers below for what's been achieved before and how to read a
   near-perfect result.

## Best win rate vs. random opponents achieved so far (whole project history)

- **Single best sample: 98.125% (157/160)** — hit twice (64-unit round-0 net
  and that lineage's round 1, both 2026-12-05, both via full MCTS search).
- **More meaningful, reproducibility-checked number**: the production bot's
  pooled baseline (two independent 160-game runs, 97.5% + 93.75%) =
  **95.625% (306/320)**, logged 2026-12-05 as the established yardstick, full
  MCTS (`DEFAULT_MCTS_CONFIG`-style search, not one-ply).
- **Caveat, important for interpreting the final step-5 result**: this
  benchmark has been **near-ceiling since 2026-11-25** (the very first
  MCTS-tree-search improvement jumped straight to 84.6%→93.3%), and the
  project's own math says even 157/160 isn't quite enough to call a result
  significantly better than the 95.625% pooled baseline — so 160/160 itself,
  while a clean and satisfying target, is a coarse go/no-go check at this
  near-ceiling level, not a fine-grained one. If it's not reached, don't read
  too much into small misses (158/160 vs 160/160) — look at whether the
  result clears the baseline with a real margin over multiple runs.
