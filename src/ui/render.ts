import type { Color } from '../engine/types';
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
  /** Shows how many of a colour's pawns have reached home, as a badge along
   *  the bottom of its yard (finished pawns all share the one tiny centre
   *  square, so they're hard to count there). */
  setHomeCount: (color: Color, n: number) => void;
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

  const hub = document.createElement('div');
  hub.className = 'hub';
  hub.style.cssText = gridStyle(8, 8, 3, 3);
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
    // occupies which arm — so this anchors to a fixed abs index, not to
    // "whichever color is currently called green".
    const displayNum = ((abs - NUMBERING_ANCHOR_ABS + RING.length) % RING.length) + 1;
    label.textContent = String(displayNum);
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

  const homeBadges = {} as Record<Color, HTMLDivElement>;
  for (const c of COLORS) {
    const box = YARD_BOX[c];
    const badge = document.createElement('div');
    badge.className = `home-badge home-badge-${c}`;
    // Bottom row of the yard, below the slot markers (rows 2 and 5) and clear of the dice (rows 0-1).
    badge.style.cssText = gridStyle(box.row + box.size - 1, box.col + 1, 1, box.size - 2);
    board.appendChild(badge);
    homeBadges[c] = badge;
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
    const box = YARD_BOX[color];
    const colSpan = 4;
    const colOffset = Math.floor((box.size - colSpan) / 2);
    diceOverlayEl.className = `dice-overlay dice-overlay-${color}`;
    diceOverlayEl.style.cssText = gridStyle(box.row, box.col + colOffset, 2, colSpan);
    diceOverlayEl.hidden = false;
  }

  function setHomeCount(color: Color, n: number) {
    const badge = homeBadges[color];
    if (badge.dataset.count === String(n)) return;
    badge.dataset.count = String(n);
    badge.replaceChildren();
    const label = document.createElement('span');
    label.textContent = `Home ${n}/4`;
    badge.appendChild(label);
    for (let i = 0; i < 4; i++) {
      const pip = document.createElement('span');
      pip.className = i < n ? 'home-pip filled' : 'home-pip';
      badge.appendChild(pip);
    }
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
  };
}
