import './style.css';
import { App } from './ui/app';
import type { Color } from './engine/types';

const seatSelects: Partial<Record<Color, HTMLSelectElement>> = {
  red: document.querySelector<HTMLSelectElement>('#seat-red')!,
  blue: document.querySelector<HTMLSelectElement>('#seat-blue')!,
  yellow: document.querySelector<HTMLSelectElement>('#seat-yellow')!,
  green: document.querySelector<HTMLSelectElement>('#seat-green')!,
};

const app = new App({
  boardContainer: document.querySelector<HTMLDivElement>('#board-container')!,
  logContainer: document.querySelector<HTMLDivElement>('#log')!,
  statusContainer: document.querySelector<HTMLDivElement>('#status')!,
  streakContainer: document.querySelector<HTMLDivElement>('#streak')!,
  newGameButton: document.querySelector<HTMLButtonElement>('#new-game')!,
  seatSelects,
});

for (const sel of Object.values(seatSelects)) {
  sel?.addEventListener('change', () => app.newGame());
}
