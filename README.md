# Parcheesi

A from-scratch Parcheesi implementation with a strong AI opponent, playable in the browser.

**Play it: https://jazeem.github.io/parcheesi-zero/**

You play Red against three bots. Every bot plays only for its own win: there is no
teaming up against the human.

## How the bot plays

1. **Value network.** A small neural network (326 board features → 64 hidden units → 1
   output) looks at a position from one player's point of view and estimates that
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

1. **Self-play.** The champion (network + search) plays thousands of four-player games
   against itself, recording every position.
2. **Labelling.** Each position gets a training target that blends who actually won the
   game (25%) with what the champion's one-turn-lookahead search thinks the position is
   worth (75%). The search's estimate is far less noisy than a single game's result, so
   the network learns to predict what its own search would conclude.
3. **Training.** A new network starts from the champion's weights and is trained on
   those positions. Snapshots are saved along the way as candidates.
4. **Head-to-head.** Each candidate plays the champion at the same table: two seats
   each, on identical dice, then again with seats swapped. This cancels out seat and
   dice luck.
5. **Promotion.** A candidate replaces the champion only if it wins by a statistically
   significant margin. Small edges are settled with a sequential test (SPRT) that keeps
   playing until it can tell a real gain of ~2.5 points from noise. Most candidates fail,
   and that is the point: lucky streaks don't get promoted.
6. **Repeat** with the new champion generating the next round of games.

Changes to the search itself (beam width, depth, the rollout tie-break) go through the
same head-to-head gate. The final judge is a human: the current champion beat its author
15 games in a row.

## Running it

```bash
npm install
npm run dev      # open the printed localhost URL
npm run build    # production build
npm test         # engine + UI tests (vitest)
npx tsx src/sim/selfplay.ts       # fast AI-strength sanity sweep (small, weak MCTS budgets)
npx tsx src/sim/selfplay_prod.ts  # slower sweep using the real in-game AI settings
```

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
  caps out at 2 pawns). The shared home square is the one exception, since
  every finished pawn of every color piles up there. Rolling a **double** is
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
  player's most advanced pawn back to the yard.
- The game ends as soon as one player brings all 4 pawns home (ranking the
  remaining finishers is not implemented).

## Architecture

```
src/engine/   pure rules engine (board geometry, move generation, turn/dice flow)
src/ai/       heuristic evaluator, dice-odds math, and the Monte Carlo AI
src/ui/       board layout/rendering and the browser app
src/sim/      self-play scripts used to sanity-check AI strength
```

The engine is pure and immutable (`GameState` in, new `GameState` out), which
is what makes the AI search tractable: every candidate move can be applied to a
cheap clone without touching the real game state.

### The AI

`src/ai/heuristic.ts` scores a position from one color's point of view: pawn
progress (more for being deep in the home column), a bonus for holding
blockades, and a capture-risk penalty computed from the *exact* 36-roll
probability that an exposed pawn gets hit next turn (`src/ai/dice-odds.ts`).
This heuristic alone already beats a random player roughly 3-to-1 in a 4-player
game.

`src/ai/mcts.ts` is the "Superhuman AI" option. For the dice actually rolled,
it root-level Monte-Carlo searches the available placements with UCB1, and
evaluates each by simulating the rest of the game (every seat, including its
own future turns) with the heuristic policy to a real win/loss outcome,
averaging over as many simulations as fit in its time budget. This lets it
correctly value moves a 1-ply heuristic snapshot misjudges — e.g. it will
voluntarily take a `-X` looking move (by the immediate heuristic score) when
simulation shows it actually wins more often in the long run (getting a third
pawn into play instead of grabbing an immediately-available capture, say).
`src/sim/selfplay_prod.ts` exercises this at the exact settings the live game
uses, playing it against the plain heuristic bot and reporting the win rate.

The AI runs inside a Web Worker (`src/ai/worker.ts` / `src/ai/client.ts`) so it
never blocks the UI thread while it "thinks".
