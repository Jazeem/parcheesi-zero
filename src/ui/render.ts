import type { Color } from '../engine/types';
import { HOME } from '../engine/types';
import { COLORS } from '../engine/types';
import { isSafeAbs, START_INDEX } from '../engine/board';
import type { Cell } from './layout';
import { GRID, RING, HOME_COLUMNS, HOME_CENTER, YARD_BOX, YARD_SLOTS, cellFor } from './layout';

export interface PawnEl {
  el: HTMLDivElement;
}

export interface BoardHandles {
  boardEl: HTMLDivElement;
  pawnEls: Record<Color, PawnEl[]>;
  /** `stackSlot` (0-3, from layout's computeStackSlots) places the pawn in one
   *  quadrant of its cell instead of centered at full size, for when it shares
   *  the cell with another pawn (e.g. a blockade) — omit it otherwise. */
  setPawnPosition: (color: Color, index: number, r: number, stackSlot?: number) => void;
  setPawnMovable: (color: Color, index: number, movable: boolean) => void;
  setPawnSelected: (color: Color, index: number, selected: boolean) => void;
  clearPawnStates: () => void;
  highlightDestination: (cell: Cell, on: boolean) => void;
  clearDestinationHighlights: () => void;
  setCellClickHandler: (handler: (cell: Cell) => void) => void;
  /** Highlights the yard of whichever color's turn it currently is (and moves
   *  the dice overlay there — see diceOverlayEl), so the turn moving from
   *  player to player (including through forfeited ones) is easy to see at a
   *  glance. Pass null to clear it (e.g. game over). */
  setActiveYard: (color: Color | null) => void;
  /** Container positioned over whichever yard is active; the caller fills in
   *  its children (dice, bonus chips) directly. Hidden when there's no active
   *  color (see setActiveYard). */
  diceOverlayEl: HTMLDivElement;
  /** Shows how many of a colour's pawns have reached home, as a number in
   *  that colour's triangle of the centre home square (finished pawns would
   *  otherwise all pile up on one tiny cell, so they're hidden instead). */
  setHomeCount: (color: Color, n: number) => void;
  /** Receives every tap on the board as a fractional grid position (row/col in
   *  cell units), before any pawn or cell handler. Return true if handled —
   *  this is how near-miss taps on a phone still hit the closest target. Not
   *  called when the board has no layout (e.g. jsdom in tests). */
  setTapHandler: (handler: (pos: { row: number; col: number }) => boolean) => void;
  /** Marks the square the last move landed on (in the mover's colour). */
  setLastMove: (cell: Cell | null, color?: Color) => void;
  /** A passive confetti shower in the winner's colour over the board, which
   *  clears itself after a few seconds and never blocks taps. Pass null to
   *  clear it early (e.g. on a new game). */
  celebrate: (color: Color | null) => void;
}

function gridStyle(row: number, col: number, rowSpan = 1, colSpan = 1): string {
  return `grid-row: ${row + 1} / span ${rowSpan}; grid-column: ${col + 1} / span ${colSpan};`;
}

/** Fixed abs index that the printed board numbering treats as square "1",
 *  matching the reference board. This is a physical-layout constant, not tied
 *  to any particular color, so it stays put even as colors are reassigned. */
const NUMBERING_ANCHOR_ABS = 17;

function markCellCoords(el: HTMLElement, cell: Cell) {
  el.dataset.row = String(cell.row);
  el.dataset.col = String(cell.col);
}

export function buildBoard(
  container: HTMLElement,
  onPawnClick: (color: Color, index: number) => void,
): BoardHandles {
  container.innerHTML = '';
  const board = document.createElement('div');
  board.className = 'board';
  board.style.setProperty('--grid', String(GRID));

  const yardEls: Record<Color, HTMLDivElement> = {} as Record<Color, HTMLDivElement>;
  for (const c of COLORS) {
    const box = YARD_BOX[c];
    const yard = document.createElement('div');
    yard.className = `yard yard-${c}`;
    yard.style.cssText = gridStyle(box.row, box.col, box.size, box.size);
    board.appendChild(yard);
    yardEls[c] = yard;
  }

  // The 3x3 hub is the home square: four triangles, each pointing at its
  // colour's home column, holding that colour's finished-pawn count.
  const hub = document.createElement('div');
  hub.className = 'hub';
  hub.style.cssText = gridStyle(8, 8, 3, 3);
  const homeCounts = {} as Record<Color, HTMLSpanElement>;
  for (const c of COLORS) {
    const count = document.createElement('span');
    count.className = `home-count home-count-${c}`;
    count.textContent = '0';
    hub.appendChild(count);
    homeCounts[c] = count;
  }
  board.appendChild(hub);

  // Positioned over whichever yard is active (see setActiveYard); hidden via
  // the `hidden` attribute when nobody's turn is current.
  const diceOverlayEl = document.createElement('div');
  diceOverlayEl.className = 'dice-overlay';
  diceOverlayEl.hidden = true;
  board.appendChild(diceOverlayEl);

  RING.forEach((cell, abs) => {
    const div = document.createElement('div');
    div.className = 'cell ring-cell';
    if (isSafeAbs(abs)) div.classList.add('safe');
    for (const c of COLORS) {
      if (START_INDEX[c] === abs) div.classList.add(`start-${c}`);
    }
    div.style.cssText = gridStyle(cell.row, cell.col);
    markCellCoords(div, cell);
    const label = document.createElement('span');
    label.className = 'cell-num';
    // The printed numbering is a fixed property of the physical board layout
    // (matching the reference image), independent of which color currently
    // occupies which arm — so this anchors to a fixed abs index.
    label.textContent = String(((abs - NUMBERING_ANCHOR_ABS + RING.length) % RING.length) + 1);
    div.appendChild(label);
    board.appendChild(div);
  });

  for (const c of COLORS) {
    HOME_COLUMNS[c].forEach((cell) => {
      const div = document.createElement('div');
      div.className = `cell home-col home-col-${c}`;
      div.style.cssText = gridStyle(cell.row, cell.col);
      markCellCoords(div, cell);
      board.appendChild(div);
    });
  }

  // One shared "home" square at the hub's center — every color's finished
  // pawns end up stacked here together.
  const centerDiv = document.createElement('div');
  centerDiv.className = 'cell home-center';
  centerDiv.style.cssText = gridStyle(HOME_CENTER.row, HOME_CENTER.col);
  markCellCoords(centerDiv, HOME_CENTER);
  board.appendChild(centerDiv);

  for (const c of COLORS) {
    YARD_SLOTS[c].forEach((cell) => {
      const div = document.createElement('div');
      div.className = `slot-marker slot-marker-${c}`;
      div.style.cssText = gridStyle(cell.row, cell.col);
      board.appendChild(div);
    });
  }

  container.appendChild(board);

  const pawnEls: Record<Color, PawnEl[]> = { red: [], blue: [], yellow: [], green: [] };
  for (const c of COLORS) {
    for (let i = 0; i < 4; i++) {
      const el = document.createElement('div');
      el.className = `pawn pawn-${c}`;
      el.dataset.color = c;
      el.dataset.index = String(i);
      const cell = cellFor(c, -1, i);
      el.style.cssText = gridStyle(cell.row, cell.col);
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onPawnClick(c, i);
      });
      board.appendChild(el);
      pawnEls[c].push({ el });
    }
  }

  // Quadrant margins (top right bottom left) that shrink a pawn into one
  // corner of its cell when it shares that cell with another pawn, instead of
  // the CSS class's default 12%-all-round (which fully overlaps same-cell
  // pawns into what looks like a single one).
  const STACK_SLOT_MARGINS = ['6% 50% 50% 6%', '50% 6% 6% 50%', '6% 6% 50% 50%', '50% 50% 6% 6%'];

  function setPawnPosition(color: Color, index: number, r: number, stackSlot?: number) {
    const cell = cellFor(color, r, index);
    const el = pawnEls[color][index].el;
    // Finished pawns slide into the centre, then fade out: the hub's counts show them.
    el.classList.toggle('at-home', r === HOME);

    // grid-row/grid-column aren't continuously interpolable, so a plain CSS
    // transition on them never actually animates — the pawn just teleports.
    // Fake a real slide with the FLIP technique instead: capture where the
    // pawn visually is before moving it, jump it to the new grid cell, then
    // use a transform to make it LOOK like it never left its old spot, and
    // finally clear that transform so the transition animates it sliding in.
    const before = el.getBoundingClientRect();
    el.style.gridRow = `${cell.row + 1} / span 1`;
    el.style.gridColumn = `${cell.col + 1} / span 1`;
    // '' clears any previous override, falling back to the CSS class's 12%.
    el.style.margin = stackSlot === undefined ? '' : STACK_SLOT_MARGINS[stackSlot];
    const after = el.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.top - after.top;

    if (dx !== 0 || dy !== 0) {
      el.style.transition = 'none';
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      void el.offsetWidth; // force a reflow so the jump above is committed before animating away
      el.style.transition = '';
      el.style.transform = '';
    }
  }

  function setPawnMovable(color: Color, index: number, movable: boolean) {
    pawnEls[color][index].el.classList.toggle('movable', movable);
  }

  function setPawnSelected(color: Color, index: number, selected: boolean) {
    pawnEls[color][index].el.classList.toggle('selected', selected);
  }

  function clearPawnStates() {
    for (const c of COLORS) {
      for (const p of pawnEls[c]) {
        p.el.classList.remove('movable', 'selected');
      }
    }
  }

  function highlightDestination(cell: Cell, on: boolean) {
    const el = board.querySelector<HTMLDivElement>(`[data-row="${cell.row}"][data-col="${cell.col}"]`);
    el?.classList.toggle('highlight-dest', on);
  }

  function clearDestinationHighlights() {
    board.querySelectorAll('.highlight-dest').forEach((el) => el.classList.remove('highlight-dest'));
  }

  function setActiveYard(color: Color | null) {
    for (const c of COLORS) {
      yardEls[c].classList.toggle('active-turn', c === color);
    }
    if (color === null) {
      diceOverlayEl.hidden = true;
      return;
    }
    // Centred in the yard, in the gap between its two rows of pawn slots
    // (slot rows 2 and 5), so the dice never touch the pawns.
    const box = YARD_BOX[color];
    diceOverlayEl.className = `dice-overlay dice-overlay-${color}`;
    diceOverlayEl.style.cssText = gridStyle(box.row + 3, box.col + 1, 2, box.size - 2);
    diceOverlayEl.hidden = false;
  }

  function setHomeCount(color: Color, n: number) {
    const el = homeCounts[color];
    el.textContent = String(n);
    el.classList.toggle('none', n === 0);
  }

  let tapHandler: ((pos: { row: number; col: number }) => boolean) | null = null;
  board.addEventListener(
    'click',
    (e) => {
      if (!tapHandler) return;
      const rect = board.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const pos = {
        row: ((e.clientY - rect.top) / rect.height) * GRID,
        col: ((e.clientX - rect.left) / rect.width) * GRID,
      };
      if (tapHandler(pos)) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );

  function setTapHandler(handler: (pos: { row: number; col: number }) => boolean) {
    tapHandler = handler;
  }

  function setLastMove(cell: Cell | null, color?: Color) {
    board.querySelectorAll('.last-move').forEach((el) => {
      el.classList.remove('last-move', ...COLORS.map((c) => `last-move-${c}`));
    });
    if (!cell) return;
    const el = board.querySelector<HTMLDivElement>(`[data-row="${cell.row}"][data-col="${cell.col}"]`);
    if (el) el.classList.add('last-move', `last-move-${color}`);
  }

  // Shades of the winner's colour only (base, lighter, darker).
  const CONFETTI_COLORS: Record<Color, string[]> = {
    red: ['#e24b4b', '#f08080', '#b83232'],
    blue: ['#2f7de1', '#6fa5ee', '#1f5bb0'],
    yellow: ['#e0a718', '#f0c757', '#b08010'],
    green: ['#3a9d55', '#6fc286', '#27773e'],
  };

  let celebrationTimer: ReturnType<typeof setTimeout> | undefined;
  function celebrate(color: Color | null) {
    clearTimeout(celebrationTimer);
    board.querySelector('.celebration')?.remove();
    if (!color) return;
    const overlay = document.createElement('div');
    overlay.className = `celebration celebration-${color}`;
    const palette = CONFETTI_COLORS[color];
    for (let i = 0; i < 90; i++) {
      const bit = document.createElement('span');
      bit.className = i % 3 === 0 ? 'confetti confetti-round' : 'confetti';
      bit.style.left = `${Math.random() * 100}%`;
      bit.style.background = palette[i % palette.length];
      bit.style.animationDelay = `${Math.random() * 1.2}s`;
      bit.style.animationDuration = `${2.4 + Math.random() * 1.8}s`;
      bit.style.setProperty('--drift', `${(Math.random() - 0.5) * 120}px`);
      bit.style.setProperty('--spin', `${(Math.random() < 0.5 ? -1 : 1) * (360 + Math.random() * 720)}deg`);
      overlay.appendChild(bit);
    }
    board.appendChild(overlay);
    // Longest piece: 1.2s delay + 4.2s fall.
    celebrationTimer = setTimeout(() => overlay.remove(), 5600);
  }

  let cellClickHandler: ((cell: Cell) => void) | null = null;
  board.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const cellEl = target.closest<HTMLElement>('[data-row][data-col]');
    if (!cellEl || !cellClickHandler) return;
    cellClickHandler({ row: Number(cellEl.dataset.row), col: Number(cellEl.dataset.col) });
  });

  function setCellClickHandler(handler: (cell: Cell) => void) {
    cellClickHandler = handler;
  }

  return {
    boardEl: board,
    pawnEls,
    setPawnPosition,
    setPawnMovable,
    setPawnSelected,
    clearPawnStates,
    highlightDestination,
    clearDestinationHighlights,
    setCellClickHandler,
    setActiveYard,
    diceOverlayEl,
    setHomeCount,
    setTapHandler,
    setLastMove,
    celebrate,
  };
}
