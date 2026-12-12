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

## 2026-12-09 outcome of the first full run, and the idea backlog

The plan above ran end to end on 2026-12-09 (details in BENCHMARKS.md):
round 0 bootstrapped fine, round 1 failed at 1x/3x/9x batch sizes (500 /
1,500 / 4,500 games; the 500-game retrain was a real regression to ~21% vs.
a measured 25.39% self-play baseline), so the loop "plateaued" at round 0.
Round 0 + MCTS scored 311/320 vs random bots (ties the 95.625% baseline).

Leading hypothesis for the regression/plateau: each round's outcome labels
carry very little information (~1 noisy bit per game), the warm-started
fine-tune fits game-specific noise that flips near-tied move comparisons,
the ~50-game val set is too small to catch that, and training only on the
narrow greedy self-play distribution lets values of off-path states drift.

Protocol note: every round's self-play is generated right after a promote or
revert, so live == frozen during generation. All 4 seats therefore play the
same policy, and the 4-perspective labels of `train-value-net.ts` are valid
without changing the arms-race protocol — only the trainer changes.

Backlog — each tested in isolation from the round-0 net, one-ply eval vs.
round 0 (live == frozen baseline measured at 25.39%, n=8,000), large samples
(>=4,000 games) plus a fresh-seed confirmation before believing anything:

- **E0 diagnostic**: snapshot every epoch of the 500-game retrain and
  benchmark each — does the regression appear after epoch 1 or grow with
  training? (Explains the failure rather than fixing it.)
- **E1 4-perspective labels**: `train-value-net.ts` (lr 0.01) on the same
  self-play data — 4x the labels for free.
- **E2 replay**: mix a slice of the random-play bootstrap data into every
  retrain to anchor off-path states and limit forgetting.
- **E3 exploration**: epsilon (~0.05-0.1) random moves during self-play
  generation so under-rated moves get tried and corrected.
- **E4 epoch selection by win rate**: pick the snapshot by one-ply win rate,
  then confirm on fresh seeds (instead of best val loss).
- **E5 TD(lambda) labels**: bootstrap off the net's own later estimates to
  cut outcome-label noise.
- **E6 lower LR / fewer epochs**: e.g. lr 0.003, to make each round a
  smaller, safer step.
- **E7 re-bootstrap round 0 with 4-perspective labels** on the random data
  (2.26M examples instead of 565k).

### Backlog results so far (2026-12-09)

- **E0 — done.** Root cause found: win rate DECLINES monotonically with
  training epochs while val loss keeps improving, so best-val-loss selection
  picks an overtrained net (500-game retrain: epoch 1 = 29%, epoch 16 = 20%,
  epoch 40 = 14%). **Pick the epoch by one-ply win rate (E4), confirm on
  fresh seeds against the previous net's own baseline on those same seeds.**
- **E1 — done, big win.** `train-value-net.ts` 4-perspective labels at 4,500
  games: ~34-36% vs. the previous net (confirmed 34.34% vs. 26.30%).
- **E2 — done, no help.** Replaying random-play data didn't stop the
  overtraining decline; dropped.
- **Revised loop (supersedes steps 1-4 above):** generate 4,500 one-ply
  self-play games with live == frozen; `train-value-net.ts <dir> 32 4 0.01`
  with `SNAPSHOT_DIR` set; benchmark epochs 1-4 (4,000 games each, plus the
  previous net vs. itself on the same seeds); confirm the best epoch on
  8,000 fresh-seed games, promote if two-proportion z >= 1.96 vs. the
  previous net on those same seeds; on failure retry once at 13,500 games.
  (Round 3's 13,500-game retry used `CHECKPOINT_STRIDE=3` for memory; since
  2026-12-09 `train-value-net.ts` encodes features one mini-batch at a time
  — byte-identical weights to the old eager version, verified — so all
  13,500 games fit unstrided: 8.2M train examples, 2.5GB peak, ~5 min/epoch.
  Leave CHECKPOINT_STRIDE at its default of 1.)
- **Result:** round 1 (34.3% vs. round 0) and round 2 (31.8% vs. round 1)
  promoted; round 3 failed at 4,500 and narrowly at 13,500 (z=1.91). Round 2
  beats 3x round 0 at 40.2%. Round 2 is live and frozen.
- **2026-12-10 follow-ups:**
  - Round 3 re-run unstrided (all 13,500 games): best epoch 1, confirmed
    26.31% vs. round 2's 25.21% (z~1.59). Not promoted.
  - E6 lower LR + quarter-epoch snapshots (`SNAPSHOTS_PER_EPOCH=4`, lr
    0.003): best snapshot 0.75 epochs at 28.30% on selection seeds, but only
    26.85% vs. 26.24% on confirmation (z~0.88). Not promoted. The one-ply
    loop has plateaued at round 2: three round-3 recipes give +0.6-1.3 points.
  - Round 2 + MCTS vs. 3 random bots: 302/320 (round 0: 311/320, same seeds;
    z~-1.77, near ceiling, not informative).
  - Browser fix: `src/ui/app.ts` passed RANDOM_VALUE_MCTS_CONFIG (contains
    the valueFn function) to the worker via postMessage, which threw and hung
    every 'value-net' seat since a55c8ff. Now passes no config; the worker
    defaults to RANDOM_VALUE_MCTS_CONFIG.
- **Still untested:** E3 exploration, E5 TD(lambda) labels, E7 4-perspective
  re-bootstrap of round 0, a bigger net (hidden 64/128), opponent pools,
  MCTS leaf-eval changes (pure net / network-greedy rollouts), and longer
  search time for human play.

## 2026-12-11 overnight: a 64-unit net plus network-leaf search beats the old champion

- A 64-hidden-unit, 326-feature net was trained from scratch on all one-ply
  self-play data from rounds 1–2 (lr 0.05, quarter-epoch snapshots). Its
  one-ply strength is huge: 68.65% against 3× the old 313-feature round 2.
- Under the live random-rollout search it only ties the old net (48.4%).
  With `leafEval: 'network'` it beats the old net running its own best
  search: 235/384 = 61.2% (z≈4.4, two independent 192-game runs).
- Controls: the old net with network leaves drops to 20.8% against itself
  with rollouts, and with both nets on network leaves the 64-unit net wins
  87.0%. The gain comes from the net, which is now good enough for search
  to rely on directly.
- Other snapshots, a mixed random+self-play variant and a hybrid leaf were
  all tied with the champion (best: epoch 1 at 53.65%, z≈1.0).
- Champion weights: `src/ai/value-net-weights-h64.json`. Old 313-feature
  round 2 kept at `src/ai/value-net-weights-old-round2-313.json`. Same-table
  harness: `scripts/benchmark-h2h-mcts.ts` (per-side modes: 'oneply' or a
  JSON MctsConfig override).
- Not yet done: the browser bot still runs the new-lineage 32-unit round 2
  with random rollouts. Deploying the champion means copying its weights to
  `value-net-weights.json` and making the worker use `leafEval: 'network'`.

## 2026-12-11 afternoon: round 1 of the new arms race (from the 64-unit champion) did not promote

`hround.sh`-style round: 13,500 one-ply self-play games from the champion, warm-start, lr 0.01, 2 epochs, quarter-epoch snapshots, one-ply screen, then MCTS head-to-heads (both sides network-leaf). The best snapshot (0.25 epoch) scored 57.8% in its 192-game screen, but only 54.2% and then 50.0% on two fresh 384-game confirmations (pooled 52.1%, z 1.15). The champion (`value-net-weights-h64.json`) stays live and frozen. Takeaway: one-ply self-play data no longer moves this net much. The next lever is likely data from games played *with* network-leaf search (stronger play, and the same decision procedure the bot actually uses), or a larger net.

## 2026-12-12 overnight: search-generated self-play beats the 64-unit champion

New `scripts/generate-search-selfplay-data.ts` plays every seat with the live bot (64-unit net + network-leaf MCTS) instead of one-ply. Round 2 (2,400 games) reached 53.3% over 768 fresh head-to-head games (z 1.80, not promoted); round 3 (2,000 more games, trained on all ~4,400) reached **53.9% (z 2.17) and was promoted** — `src/ai/value-net-weights-search-r3.json`, now `value-net-weights.json` and the frozen opponent. The previous champion stays at `value-net-weights-h64.json`. Notes: (1) the one-ply screen is now useless for picking snapshots (every snapshot scores below the champion one-ply, yet the best ones win under search), so future rounds should screen with short search h2hs instead; (2) the best snapshot comes early (0.25–0.75 epoch at lr 0.01); (3) generation costs ~640 games/hour on 8 cores, so data volume is the bottleneck.
