import './style.css';
import { App } from './ui/app';

new App({
  boardContainer: document.querySelector<HTMLDivElement>('#board-container')!,
  logContainer: document.querySelector<HTMLDivElement>('#log')!,
  statusContainer: document.querySelector<HTMLDivElement>('#status')!,
  streakContainer: document.querySelector<HTMLDivElement>('#streak')!,
  newGameButton: document.querySelector<HTMLButtonElement>('#new-game')!,
  // No seat menus: Red is always you, the other three are the live bot.
  seatSelects: {},
  logToggle: document.querySelector<HTMLInputElement>('#log-games') ?? undefined,
  downloadLogsButton: document.querySelector<HTMLButtonElement>('#download-logs') ?? undefined,
});
