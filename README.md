# Parcheesi

A from-scratch Parcheesi implementation with a strong AI opponent, playable in the browser.

**Play it: https://jazeem.github.io/parcheesi-zero/**

The bots use a small neural value network (trained from self-play and search) inside a
2-ply expectimax search, with short rollouts to break near-ties. Every bot plays for its
own win. How it got here, experiment by experiment, is in [BENCHMARKS.md](BENCHMARKS.md).

## Running it

```bash
npm install
npm run dev      # open the printed localhost URL
npm run build    # production build
npm test         # engine + UI tests (vitest)
npx tsx src/sim/selfplay.ts       # fast AI-strength sanity sweep (small, weak MCTS budgets)
npx tsx src/sim/selfplay_prod.ts  # slower sweep using the real in-game AI settings
```

Pick a controller (You / Superhuman AI / Heuristic bot / Random bot) for each of the
four seats and click **New Game**. As the human player, click a highlighted pawn, then
click one of its highlighted destination squares to move it.

If a roll (or a bonus move) can't be used by anything, play pauses for ~2 seconds
on that forfeit before moving on, so a chain of "nobody can move" turns is easy to
follow instead of jumping straight to wherever it happens to land.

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
