// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { App } from './app';

function makeDom() {
  document.body.innerHTML = `
    <div id="board-container"></div>
    <div id="log"></div>
    <div id="status"></div>
    <div id="dice"></div>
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
    diceContainer: document.querySelector<HTMLDivElement>('#dice')!,
    newGameButton: document.querySelector<HTMLButtonElement>('#new-game')!,
    seatSelects: {
      red: document.querySelector<HTMLSelectElement>('#seat-red')!,
      blue: document.querySelector<HTMLSelectElement>('#seat-blue')!,
      yellow: document.querySelector<HTMLSelectElement>('#seat-yellow')!,
      green: document.querySelector<HTMLSelectElement>('#seat-green')!,
    },
  };
}

describe('App DOM wiring', () => {
  it('builds the full board with expected element counts', () => {
    const opts = makeDom();
    new App(opts);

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

  it('shows dice and a status line once the game starts', () => {
    const opts = makeDom();
    new App(opts);
    expect(opts.statusContainer.textContent).toBeTruthy();
    // lastRoll should be populated by startGame before the first render.
    expect(opts.diceContainer.children.length).toBeGreaterThan(0);
  });

  it('lets a human pawn with a single legal move be clicked and applied', () => {
    const opts = makeDom();
    const app = new App(opts);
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
  });

  it('new game button resets the board without throwing', () => {
    const opts = makeDom();
    const app = new App(opts);
    expect(() => app.newGame()).not.toThrow();
  });

  it('new game clears the move log from the previous game', () => {
    const opts = makeDom();
    const app = new App(opts);
    (app as any).log('a leftover move from the previous game');
    expect(opts.logContainer.childElementCount).toBeGreaterThan(0);

    app.newGame();

    expect(opts.logContainer.childElementCount).toBe(0);
  });
});
