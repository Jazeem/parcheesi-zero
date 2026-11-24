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
  setPawnPosition: (color: Color, index: number, r: number) => void;
  setPawnMovable: (color: Color, index: number, movable: boolean) => void;
  setPawnSelected: (color: Color, index: number, selected: boolean) => void;
  clearPawnStates: () => void;
  highlightDestination: (cell: Cell, on: boolean) => void;
  clearDestinationHighlights: () => void;
  setCellClickHandler: (handler: (cell: Cell) => void) => void;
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

  for (const c of COLORS) {
    const box = YARD_BOX[c];
    const yard = document.createElement('div');
    yard.className = `yard yard-${c}`;
    yard.style.cssText = gridStyle(box.row, box.col, box.size, box.size);
    board.appendChild(yard);
  }

  const hub = document.createElement('div');
  hub.className = 'hub';
  hub.style.cssText = gridStyle(8, 8, 3, 3);
  board.appendChild(hub);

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

  function setPawnPosition(color: Color, index: number, r: number) {
    const cell = cellFor(color, r, index);
    const el = pawnEls[color][index].el;
    el.style.cssText = gridStyle(cell.row, cell.col);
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
  };
}
