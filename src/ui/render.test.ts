// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildBoard } from './render';

describe('home counts in the centre square', () => {
  it('shows each colour’s finished-pawn count in its triangle', () => {
    const container = document.createElement('div');
    const board = buildBoard(container, () => {});
    board.setHomeCount('green', 3);
    const green = container.querySelector('.hub .home-count-green')!;
    expect(green.textContent).toBe('3');
    expect(green.classList.contains('none')).toBe(false);
    const red = container.querySelector('.hub .home-count-red')!;
    expect(red.textContent).toBe('0');
    board.setHomeCount('red', 0);
    expect(red.classList.contains('none')).toBe(true);
  });

  it('hides a pawn once it reaches home', () => {
    const container = document.createElement('div');
    const board = buildBoard(container, () => {});
    board.setPawnPosition('blue', 0, 71);
    expect(board.pawnEls.blue[0].el.classList.contains('at-home')).toBe(true);
    board.setPawnPosition('blue', 0, 70);
    expect(board.pawnEls.blue[0].el.classList.contains('at-home')).toBe(false);
  });

  it('shows a passive win celebration that can be cleared', () => {
    const container = document.createElement('div');
    const board = buildBoard(container, () => {});
    board.celebrate('green');
    const overlay = container.querySelector('.celebration-green')!;
    expect(overlay.querySelectorAll('.confetti').length).toBeGreaterThan(20);
    expect(overlay.textContent).toBe('');
    board.celebrate(null);
    expect(container.querySelector('.celebration')).toBeNull();
  });
});
