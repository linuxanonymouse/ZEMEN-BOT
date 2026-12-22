import { Keyboard } from 'grammy';

export const MENU = {
  app: '🎮 Open app',
  qr: '🪪 My QR pass',
  context: '🎯 Choose context',
  next: '▶️ Next question',
  progress: '📊 Progress',
  leaderboard: '🏆 Leaderboard',
  behind: '👥 Behind me',
  event: '🎯 Event game',
  help: '❓ Help',
} as const;

/** Persistent button keyboard shown under the chat input. */
// "Open app" is a plain text button on purpose: Telegram gives NO login data (initData) to Mini Apps opened from a
// reply-keyboard button, so the app showed "Open this from Telegram". The bot answers it with an inline button instead.
export const mainMenu = new Keyboard()
  .text(MENU.app)
  .text(MENU.qr)
  .row()
  .text(MENU.context)
  .text(MENU.next)
  .row()
  .text(MENU.progress)
  .text(MENU.leaderboard)
  .row()
  .text(MENU.behind)
  .text(MENU.event)
  .row()
  .text(MENU.help)
  .resized()
  .persistent();
