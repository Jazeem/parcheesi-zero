import './style.css';
import { App } from './ui/app';
import { BOT_VERSION } from './ui/game-logger';

document.querySelector<HTMLDivElement>('#bot-version')!.textContent = `Bot: ${BOT_VERSION}`;

const app = new App({
  boardContainer: document.querySelector<HTMLDivElement>('#board-container')!,
  logContainer: document.querySelector<HTMLDivElement>('#log')!,
  statusContainer: document.querySelector<HTMLDivElement>('#status')!,
  streakContainer: document.querySelector<HTMLDivElement>('#streak')!,
  newGameButton: document.querySelector<HTMLButtonElement>('#new-game')!,
  // No seat menus: Red is always you, the other three are the live bot.
  seatSelects: {},
});

// Dev-only handle for poking at the running app from the browser console.
if (import.meta.env.DEV) (window as unknown as { __app: App }).__app = app;
