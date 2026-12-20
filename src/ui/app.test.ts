// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { App } from './app';

function makeDom() {
  document.body.innerHTML = `
    <div id="board-container"></div>
    <div id="log"></div>
    <div id="status"></div>
    <div id="streak"></div>
    <button id="new-game"></button>
    <select id="seat-red"><option value="human" selected>Human</option></select>
    <select id="seat-blue"><option value="human" selected>Human</option></select>
    <select id="seat-yellow"><option value="human" selected>Human</option></select>
    <select id="seat-green"><option value="human" selected>Human</option></select>
  `;
  return {
    boardContainer: document.querySelector<HTMLDivElement>('#board-container')!,
    logContainer: document.querySelector<HTMLDivElement>('#log')!,
    statusContainer: document.querySelector<HTMLDivElement>('#status')!,
    streakContainer: document.querySelector<HTMLDivElement>('#streak')!,
    newGameButton: document.querySelector<HTMLButtonElement>('#new-game')!,
    forfeitPauseMs: 0, // keep tests fast/deterministic; production defaults to 2000
    aiMinMoveMs: 0,
    seatSelects: {
      red: document.querySelector<HTMLSelectElement>('#seat-red')!,
      blue: document.querySelector<HTMLSelectElement>('#seat-blue')!,
      yellow: document.querySelector<HTMLSelectElement>('#seat-yellow')!,
      green: document.querySelector<HTMLSelectElement>('#seat-green')!,
    },
  };
}

describe('App DOM wiring', () => {
  it('builds the full board with expected element counts', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle(); // drain the opening roll's settling before the test ends

    const board = opts.boardContainer.querySelector('.board')!;
    expect(board).toBeTruthy();
    expect(board.querySelectorAll('.ring-cell').length).toBe(68);
    expect(board.querySelectorAll('.home-col').length).toBe(28);
    expect(board.querySelectorAll('.home-center').length).toBe(1);
    expect(board.querySelectorAll('.yard').length).toBe(4);
    expect(board.querySelectorAll('.pawn').length).toBe(16);
    expect(board.querySelectorAll('.slot-marker').length).toBe(16);
    expect(board.querySelectorAll('.ring-cell.safe').length).toBe(12);
  });

  it('shows dice (in the active yard\'s overlay) and a status line once the game starts', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();
    expect(opts.statusContainer.textContent).toBeTruthy();
    // lastRoll should be populated by the opening roll before the first render,
    // and the overlay should be sitting over whoever's turn it is.
    const overlay = (app as any).board.diceOverlayEl as HTMLDivElement;
    expect(overlay.hidden).toBe(false);
    expect(overlay.children.length).toBeGreaterThan(0);
  });

  it('lets a human pawn with a single legal move be clicked and applied', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle(); // let the real opening roll/settling finish first

    // Force a known state: human (red) has one pawn option via a single die.
    (app as any).state = {
      ...(app as any).state,
      players: {
        ...(app as any).state.players,
        red: { color: 'red', controller: 'human', pawns: [-1, -1, -1, -1] },
      },
      order: ['red', 'blue', 'yellow', 'green'],
      turnIndex: 0,
      diceQueue: [5],
      lastRoll: [5],
      winner: null,
    };
    (app as any).aiThinking = false;
    (app as any).render();

    const pawnEl = opts.boardContainer.querySelector<HTMLDivElement>('.pawn-red[data-index="0"]')!;
    expect(pawnEl.classList.contains('movable')).toBe(true);
    pawnEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const state = (app as any).state;
    expect(state.players.red.pawns[0]).toBe(0);

    await app.whenIdle(); // drain whatever settling the forced move triggered
  });

  it('lets a capture be confirmed by clicking the opponent pawn sitting on the destination cell', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();

    // Red pawn 0 at its own start (r=0) has two options with [2,4]: die 2
    // captures a lone blue pawn 2 squares ahead, die 4 does not — so the UI
    // requires selecting the pawn first, then clicking a destination to
    // confirm which. The capturing destination is occupied by blue's pawn,
    // which sits on top of the cell and could swallow the click instead of
    // it reaching the board's cell-click handler.
    (app as any).state = {
      ...(app as any).state,
      players: {
        ...(app as any).state.players,
        red: { color: 'red', controller: 'human', pawns: [0, -1, -1, -1] },
        blue: { color: 'blue', controller: 'ai', pawns: [19, -1, -1, -1] },
      },
      order: ['red', 'blue', 'yellow', 'green'],
      turnIndex: 0,
      diceQueue: [2, 4],
      lastRoll: [2, 4],
      winner: null,
    };
    (app as any).aiThinking = false;
    (app as any).render();

    const redPawnEl = opts.boardContainer.querySelector<HTMLDivElement>('.pawn-red[data-index="0"]')!;
    redPawnEl.dispatchEvent(new MouseEvent('click', { bubbles: true })); // select it
    expect((app as any).pendingOptions.length).toBe(2);

    const bluePawnEl = opts.boardContainer.querySelector<HTMLDivElement>('.pawn-blue[data-index="0"]')!;
    bluePawnEl.dispatchEvent(new MouseEvent('click', { bubbles: true })); // click the capture destination

    const state = (app as any).state;
    expect(state.players.red.pawns[0]).toBe(2);
    expect(state.players.blue.pawns[0]).toBe(-1); // captured, sent back to the yard

    await app.whenIdle();
  });

  it('celebrates the winner once the game ends, and counts the result', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();

    (app as any).state = { ...(app as any).state, winner: 'red' };
    (app as any).render();
    expect(opts.boardContainer.querySelector('.celebration-red')).not.toBeNull();
    expect(opts.streakContainer.textContent).toContain('Won 1');

    app.newGame();
    expect(opts.boardContainer.querySelector('.celebration')).toBeNull();
    await app.whenIdle();
  });

  it('adds a result to the stored record, not to a stale copy from page load (another tab)', async () => {
    localStorage.clear();
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();
    // Another tab records games after this page loaded.
    localStorage.setItem('parcheesi-record', JSON.stringify({ wins: 3, losses: 7 }));

    (app as any).state = { ...(app as any).state, winner: 'red' };
    (app as any).render();
    expect(opts.streakContainer.textContent).toBe('Won 4 · Lost 7');
    expect(JSON.parse(localStorage.getItem('parcheesi-record')!)).toEqual({ wins: 4, losses: 7 });
    app.newGame();
    await app.whenIdle();
    localStorage.clear();
  });

  it('frees the game logs and still saves the record when storage is full', async () => {
    localStorage.clear();
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();
    localStorage.setItem('parcheesi-game-logs', '[]');
    const realSetItem = Storage.prototype.setItem;
    // Simulate a full quota: writes fail while the big log entry is present.
    Storage.prototype.setItem = function (this: Storage, k: string, v: string) {
      if (this.getItem('parcheesi-game-logs') !== null) throw new DOMException('full', 'QuotaExceededError');
      return realSetItem.call(this, k, v);
    };
    try {
      (app as any).state = { ...(app as any).state, winner: 'blue' };
      (app as any).render();
    } finally {
      Storage.prototype.setItem = realSetItem;
    }
    expect(localStorage.getItem('parcheesi-game-logs')).toBeNull();
    expect(JSON.parse(localStorage.getItem('parcheesi-record')!)).toEqual({ wins: 1, losses: 0 });
    app.newGame();
    await app.whenIdle();
    localStorage.clear();
  });

  it('new game button resets the board without throwing', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();
    expect(() => app.newGame()).not.toThrow();
    await app.whenIdle();
  });

  it('new game clears the move log from the previous game', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();
    const marker = 'a leftover move from the previous game';
    (app as any).log(marker);
    expect(opts.logContainer.textContent).toContain(marker);

    app.newGame();
    await app.whenIdle();

    // The marker must be gone — though the new game may legitimately have
    // logged its own entries already (e.g. a forfeited opening roll).
    expect(opts.logContainer.textContent).not.toContain(marker);
  });

  it('surfaces new engine-log entries (e.g. a forfeited turn) exactly once', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();
    const before = opts.logContainer.childElementCount;

    (app as any).state = {
      ...(app as any).state,
      log: [...(app as any).state.log, 'red rolled [2, 4] with no legal move — turn passes.'],
      logSeq: (app as any).state.logSeq + 1,
    };
    (app as any).flushEngineLog();

    expect(opts.logContainer.childElementCount).toBe(before + 1);
    expect(opts.logContainer.textContent).toContain('no legal move');

    // Calling it again with no new entries must not duplicate the message.
    (app as any).flushEngineLog();
    expect(opts.logContainer.childElementCount).toBe(before + 1);
  });

  it('keeps surfacing new entries after state.log has been capped and starts dropping its oldest ones', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();

    // Simulate a long game: state.log is already at its 80-entry cap (out of
    // 200 ever logged), and the DOM has already shown all of it.
    const capped = Array.from({ length: 80 }, (_, i) => `entry ${i + 121}`); // entries 121..200
    (app as any).state = { ...(app as any).state, log: capped, logSeq: 200 };
    (app as any).shownLogSeq = 200;
    const before = opts.logContainer.childElementCount;

    // One more real entry arrives — the array stays the same length (80),
    // just with its oldest entry (121) pushed out and 201 appended.
    (app as any).state = { ...(app as any).state, log: [...capped.slice(1), 'entry 201'], logSeq: 201 };
    (app as any).flushEngineLog();

    expect(opts.logContainer.childElementCount).toBe(before + 1);
    expect(opts.logContainer.textContent).toContain('entry 201');
  });

  it('still pauses on a forfeited turn once state.log is capped (late game)', async () => {
    const opts = { ...makeDom(), forfeitPauseMs: 60 };
    const app = new App(opts);
    await app.whenIdle();

    const s = (app as any).state;
    const capped = Array.from({ length: 80 }, (_, i) => `entry ${i + 121}`);
    const red = s.order.indexOf('red');
    const stuck = {
      ...s,
      players: { ...s.players, red: { ...s.players.red, pawns: [-1, -1, -1, -1] } },
      turnIndex: red,
      diceQueue: [1, 2], // no 5 to leave the yard: unusable
      bonusMoves: [],
      doubleStreak: 0,
      log: capped,
      logSeq: 200,
    };
    const started = Date.now();
    await (app as any).settleAnimated(stuck);
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
  });

  it('highlights the yard of whoever\'s turn it is, and moves the highlight when the turn changes', async () => {
    const opts = makeDom();
    const app = new App(opts);
    await app.whenIdle();

    (app as any).state = { ...(app as any).state, order: ['red', 'blue', 'yellow', 'green'], turnIndex: 0, winner: null };
    (app as any).render();
    const board = opts.boardContainer.querySelector('.board')!;
    expect(board.querySelector('.yard-red')!.classList.contains('active-turn')).toBe(true);
    expect(board.querySelector('.yard-blue')!.classList.contains('active-turn')).toBe(false);

    // Simulate the turn moving on (e.g. red's turn was forfeited mid-animation).
    (app as any).state = { ...(app as any).state, turnIndex: 1 };
    (app as any).render();
    expect(board.querySelector('.yard-red')!.classList.contains('active-turn')).toBe(false);
    expect(board.querySelector('.yard-blue')!.classList.contains('active-turn')).toBe(true);
  });
});
