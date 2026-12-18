// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildBoard } from './render';

describe('home count badge', () => {
  it('shows how many of a colour’s pawns are home, as text and filled pips', () => {
    const container = document.createElement('div');
    const board = buildBoard(container, () => {});
    board.setHomeCount('green', 3);
    const badge = container.querySelector('.home-badge-green')!;
    expect(badge.textContent).toBe('Home 3/4');
    expect(badge.querySelectorAll('.home-pip.filled')).toHaveLength(3);
    expect(badge.querySelectorAll('.home-pip')).toHaveLength(4);
  });
});
