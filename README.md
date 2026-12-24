# Parcheesi

A from-scratch Parcheesi implementation with a strong AI opponent, playable in the browser.

**Play it: https://jazeem.github.io/parcheesi-zero/**

You play Red against three bots. Every bot plays only for its own win: there is no
teaming up against the human.

## How the bot plays

1. **Value network.** A small neural network (646 board features → 256 → 32 hidden units
   → 1 output) looks at a position from one player's point of view and estimates that
   player's chance of winning.
2. **2-ply expectimax search.** For the current roll, the bot lists every legal way to
   play it and keeps the 6 the network likes best. For each of those, it looks one turn
   ahead: it averages over all 21 possible rolls of the next player and assumes that
   player answers with their own best move. The move with the highest expected value
   wins.
3. **Rollout tie-break.** When the top moves score within 0.01 of each other, each one
   is played out a few turns ahead 42 times (every player using the network), and the
   best average result decides.

The search has no time limit and no randomness, so the bot plays the same move on any
device. A slower phone just thinks longer.

## How stronger bots are made: the arms-race loop

Each new bot has to beat the current champion before it replaces it:

1. **Self-play.** The champion (network + search) plays 200,000 four-player games
   against itself, recording every position. A C++ copy of the rules and the search makes
   this practical; it is checked against the TypeScript version the page runs.
2. **Labelling.** Each position gets a training target that blends the champion's own
   one-turn-lookahead estimates from there to the end of the game with who actually won
   (a TD(λ) return, λ = 0.9).
3. **Training.** New networks are trained on those positions and the previous rounds',
   some continuing from the champion's weights and some from random weights.
4. **Head-to-head.** Each candidate plays the champion at the same table: two seats
   each, on identical dice, then again with seats swapped. This cancels out seat and
   dice luck.
5. **Promotion.** The best candidate then plays a separate match of 20,000 games on
   fresh dice, and replaces the champion only if it is clearly above 50%. Most candidates
   fail, and that is the point: lucky streaks don't get promoted.
6. **Repeat** with the new champion generating the next round of games.

**How the live network came about.** td1 came out of a long path of smaller experiments
(see `BENCHMARKS.md`), and td2 was one more step on it, only about half a point to a point
stronger. The live network, td3, comes from the loop above: it started from games played
by td2, won three further promotions, and its weights were trained from a random start on
600,000 games. With the full live search it
wins 59.9% ± 0.9 against td2 over 10,000 games.

An earlier version of the loop, with far fewer games per round, was also run from a
randomly initialised network with no other data. Twelve promotions in about 31 hours took
it from random play to a strong bot, but it then stopped improving and still lost to td1,
46% to 54%.

Changes to the search itself (beam width, depth, the rollout tie-break) go through the
same head-to-head gate. The final judge is a human: an earlier champion, td1, beat
the author 15 games in a row.

## Running it

```bash
npm install
npm run dev      # open the printed localhost URL
npm run build    # production build
npm test         # engine, AI and UI tests (vitest)
```

One round of the arms-race loop, with the native tools (options in the header of
`scripts/native/pc.cpp`; `-mcpu=apple-m1` is for Apple silicon):

```bash
mkdir -p scripts/data
clang++ -std=c++17 -O3 -mcpu=apple-m1 scripts/native/pc.cpp -o scripts/data/pc
# 1. 50,000 self-play games by the live network, with labels
scripts/data/pc gen src/ai/value-net-weights.json:n=0 50000 1 scripts/data/games.bin
# 2. train a 256x32 candidate from random weights: 3 epochs, lr 0.002, lambda 0.9
scripts/data/pc train scripts/data/candidate.json new 256 32 3 0.002 0.9 scripts/data/games.bin
# 3. candidate vs live, same table, seats swapped, up to 10,000 pairs of games
scripts/data/pc h2h scripts/data/candidate.json src/ai/value-net-weights.json 10000 3000000000
```

The older TypeScript pipeline (`generate-search-selfplay-data.ts`,
`label-search-values.ts`, `train-value-net.ts`) trains 326-input networks and is what
produced td1 and td2.

`scripts/benchmark-vs-random.ts` measures the live bot against three random
bots, and `scripts/analyse-game-logs.ts` replays games recorded in the browser
(`game-logs/`, written by the dev server).

## Rules implemented

This engine follows standard Hasbro-style Parcheesi, with a couple of explicit,
documented simplifications:

- 4 players (red, blue, yellow, green), 4 pawns each, starting in their yard.
  Which color occupies which board quadrant is configured in one place
  (`engine/board.ts`'s `START_INDEX`) — reassigning them is just a relabeling,
  not a rewrite.
- Roll two dice each turn. A pawn leaves the yard only on a **5** — either die
  showing a 5, *or* the two dice summing to 5 (e.g. rolling 2+3). Bringing a
  pawn out is a **forcing move**: whenever it's possible, it's the only move
  on offer this impulse — it overrides using that same 5 to move a pawn
  already on the board, and overrides using the two dice individually when
  only their sum gets you out.
- Each die is always played on its own — one die, one pawn move — either on
  the same pawn twice or on two different pawns. Dice are never combined to
  move one pawn by their sum (the yard-exit sum-of-5 above is the one
  exception, since it's exiting rather than a pip-count move).
- A pawn travels 64 of the ring's 68 shared squares before turning into its
  own 7-square private home column; the 8th and final square — "home" — is a
  single square at the center of the board, shared by every color.
- **Safe squares** (12 total): each color's start, one "star" square 7 ahead
  of it, and the last ring square it touches before turning home. A safe
  square can be occupied by only one color at a time — whichever pawn gets
  there first claims it, and no other color may land there (landing can't
  capture on a safe square, so there's no other way to clear it). The one
  exception is a pawn exiting its own yard: if an opponent is parked on that
  start square, exiting onto it captures them instead of being blocked.
- **Blockades**: two pawns on one square physically fill it — nothing can pass
  through or land on it, not even another pawn of the same color (so a square
  caps out at 2 pawns). Blockades only exist on the shared ring: any number
  of a player's pawns may share a square of their private home column, and
  every finished pawn of every color piles up on the shared home square. Rolling a **double** is
  a forcing move for a player with a blockade of their own, but only for the
  **first** of the two dice: they must move a pawn out of it, breaking it up,
  rather than moving a pawn that isn't part of one (with two blockades,
  either one may be broken). This only applies when the forced yard-exit
  above doesn't already take priority, and only when the blockade actually
  has a legal move to make with the roll. The second die is then free to use
  on anything — except it may not move the blockade's other pawn right back
  onto the square the first pawn just escaped to, immediately reforming the
  same blockade a few squares on, unless that's the only legal move left for it.
- **Capturing**: landing exactly on a lone opponent pawn off a safe square sends
  it back to the yard and queues a **20-pip bonus move** — a single extra move,
  usable on any one pawn, not a new roll.
- **Reaching home** queues a **10-pip bonus move** the same way.
- A pending bonus move must be used before any leftover die from the current
  roll; if it can't legally be used by anything, it's forfeited.
- **Doubles** are the only way to get an extra *roll*: they grant one, and
  three consecutive doubles forfeits the remainder of the turn and sends that
  player's most advanced pawn on the shared ring back to the yard. Pawns in
  their private home column are safe; with no pawn on the ring, nothing is
  sent back.
- The game ends as soon as one player brings all 4 pawns home (ranking the
  remaining finishers is not implemented).

## Architecture

```
src/engine/   pure rules engine (board geometry, move generation, turn/dice flow)
src/ai/       value network (features, MLP, weights) and the expectimax search
src/ui/       board layout/rendering and the browser app
scripts/      the arms-race loop: self-play, labelling, training, benchmarks
              (scripts/native/ is the fast C++ copy)
```

The engine is pure and immutable (`GameState` in, new `GameState` out), which
is what makes the AI search tractable: every candidate move can be applied to a
cheap clone without touching the real game state.

### The AI

- `src/ai/net-eval.ts` turns a position, from one colour's point of view, into the
  network's 646 inputs and a win probability; `src/ai/value-net-weights.json` holds the
  live weights. `src/ai/features.ts` and `src/ai/mlp.ts` are the plain 326-input version
  used by the older training scripts.
- `src/ai/expectimax.ts` is the search described above, and
  `LIVE_EXPECTIMAX_CONFIG` is exactly what the browser bot plays.

The AI runs inside a Web Worker (`src/ai/worker.ts` / `src/ai/client.ts`) so it
never blocks the UI thread while it "thinks".
