import { InlineKeyboard, type Bot } from 'grammy';
import type { Ctx } from './bot.js';
import { db } from './db/client.js';
import { tracks, type Student } from './db/schema.js';
import { isAdmin } from './services/admins.js';
import { parseGame } from './services/eventPuzzles.js';
import {
  createEvent,
  createGame,
  currentEvent,
  listGames,
  setEventName,
  setGameActive,
  endEvent,
  foundText,
  eventStats,
  getPlayer,
  join,
  meetups,
  nextRound,
  openAnswerWindow,
  puzzleText,
  revealsForMatched,
  revealTarget,
  setMeetNote,
  startEvent,
  submitAnswer,
  type EventRow,
  type PlayerRow,
} from './services/events.js';
import { MENU } from './menu.js';
import { esc } from './util.js';

const H = { parse_mode: 'HTML' as const };

const GAME_HELP =
  `<b>Make a new game</b> (send as ONE message):\n\n` +
  `<code>/newgame Linux basics | cyber\n` +
  `Which command lists files? | ls\n` +
  `Which command shows the current folder? | pwd\n` +
  `Which command reads a file? | cat</code>\n\n` +
  `• First line: title | track (<code>cyber</code>, <code>fullstack</code>, <code>ai</code> or <code>all</code>)\n` +
  `• Then 2 to 5 lines: question | answer\n` +
  `• Write <code>\\n</code> for a new line in a question. Put code between backticks.\n` +
  `• Answers ignore capital letters and extra spaces.\n` +
  `• Students get a random game for their course, or the built-in puzzles if there is none.`;

/** Admin side: works even for owners who never signed up as students. */
export function registerEventAdmin(bot: Bot<Ctx>) {
  const guard = async (ctx: Ctx) => !!ctx.from && (await isAdmin(ctx.from.id));

  bot.command('newgame', async (ctx) => {
    if (!(await guard(ctx))) return;
    const text = ctx.match.trim();
    if (!text) return ctx.reply(GAME_HELP, H);
    const d = parseGame(text);
    if ('error' in d) return ctx.reply(`❌ ${d.error}\n\n${GAME_HELP}`, H);
    const r = await createGame(ctx.from!.id, d);
    if ('error' in r) return ctx.reply(`❌ ${r.error}`);
    return ctx.reply(`✅ Game #${r.id} "${d.title}" is live for ${r.track} with ${d.puzzles.length} puzzles.\nStudents get it when they start a new round.\nHide it any time: /delgame ${r.id}`);
  });

  bot.command('games', async (ctx) => {
    if (!(await guard(ctx))) return;
    const g = await listGames();
    if (!g.length) return ctx.reply('No custom games yet. Students get the built-in puzzles.\n\n' + GAME_HELP, H);
    return ctx.reply(g.map((x) => `#${x.id} ${x.active ? '🟢' : '⚪️'} ${x.title} · ${x.track ?? 'all tracks'} · ${x.stages} puzzles`).join('\n') + '\n\n/newgame · /delgame id · /gameon id');
  });

  bot.command('delgame', async (ctx) => {
    if (!(await guard(ctx))) return;
    const id = Number(ctx.match.trim());
    if (!Number.isInteger(id)) return ctx.reply('Usage: /delgame <id>   (see /games)');
    const t = await setGameActive(id, false);
    return ctx.reply(t ? `⚪️ "${t}" is hidden. Rounds already started still finish. Bring it back: /gameon ${id}` : 'No game with that id.');
  });

  bot.command('gameon', async (ctx) => {
    if (!(await guard(ctx))) return;
    const id = Number(ctx.match.trim());
    if (!Number.isInteger(id)) return ctx.reply('Usage: /gameon <id>');
    const t = await setGameActive(id, true);
    return ctx.reply(t ? `🟢 "${t}" is live again.` : 'No game with that id.');
  });

  bot.command('eventname', async (ctx) => {
    if (!(await guard(ctx))) return;
    const name = ctx.match.trim();
    if (name.length < 3) return ctx.reply('Usage: /eventname <name>');
    await setEventName(name);
    return ctx.reply(`✅ The event is now called "${name}".`);
  });

  bot.command('newevent', async (ctx) => {
    if (!(await guard(ctx))) return;
    const name = ctx.match.trim();
    if (name.length < 3) return ctx.reply('Usage: /newevent <name>\nExample: /newevent Friday Code Hunt');
    const r = await createEvent(name, ctx.from!.id);
    if ('error' in r) return ctx.reply(r.error);
    return ctx.reply(
      `🚀 Event "${r.event.name}" is LIVE now. There is no minimum number of players and nothing to start: each student plays the moment they join.\n\n• Set where and when to meet: /eventnote <text>\n• Tell the club to send /event to this bot (or open the Event tab in the app) and tap Join\n• Check numbers any time: /eventstats\n• Finish it: /endevent`,
    );
  });

  bot.command('eventnote', async (ctx) => {
    if (!(await guard(ctx))) return;
    const note = ctx.match.trim();
    if (!note) return ctx.reply('Usage: /eventnote <where and when to meet>\nExample: /eventnote Cafeteria, 4:00 PM');
    const e = await setMeetNote(note);
    return ctx.reply(e ? `📍 Meet-up note saved: ${note}` : 'No event running. Create one with /newevent.');
  });

  // Only needed for events created by the older two-step flow.
  bot.command('startevent', async (ctx) => {
    if (!(await guard(ctx))) return;
    const e = await currentEvent();
    if (!e) return ctx.reply('No event running. Create one with /newevent.');
    const r = await startEvent(e);
    return ctx.reply('error' in r ? 'Events are live as soon as you create them. Nothing to start.' : `🚀 "${e.name}" is live.`);
  });

  bot.command('endevent', async (ctx) => {
    if (!(await guard(ctx))) return;
    const e = await endEvent();
    return ctx.reply(e ? `🏁 "${e.name}" is finished.` : 'No event running.');
  });

  bot.command('eventstats', async (ctx) => {
    if (!(await guard(ctx))) return;
    const e = await currentEvent();
    if (!e) return ctx.reply('No event running.');
    const rows = await eventStats(e);
    const line = (g: 'male' | 'female', label: string) => {
      const r = rows.find((x) => x.gender === g);
      return `${label}: joined ${r?.joined ?? 0}, paired ${r?.paired ?? 0}, waiting for a partner ${r?.waiting ?? 0}, finished ${r?.finished ?? 0}`;
    };
    return ctx.reply(`Event "${e.name}" (${e.status})\n${line('male', 'Men')}\n${line('female', 'Women')}${e.meetNote ? `\n📍 ${e.meetNote}` : ''}`);
  });
}

const revealText = (name: string, batch: number, note: string) =>
  `Your person is <b>${esc(name)}</b> (batch ${batch} E.C.).\n${note ? `📍 ${esc(note)}\n` : ''}\nGo and find them. Say hi! 👋`;

const WAIT_TEXT =
  '🎉 <b>You solved everything!</b>\n\nBut nobody else of your group has joined yet, so your hidden person is not here yet. I will message you the moment they join.';

async function showReveal(ctx: Ctx, me: Student, event: EventRow, p: PlayerRow) {
  if (!p.targetId) return ctx.reply(WAIT_TEXT, H);
  const t = await revealTarget(me, p);
  if (!t) return ctx.reply('That person is no longer available. Ask an admin.');
  return ctx.reply(`🎉 <b>You cracked it!</b>\n\n${revealText(t.name, t.batchYear, event.meetNote)}\n\nWant another one? You can also see everyone you found with /meet.`, {
    ...H,
    reply_markup: new InlineKeyboard().text('🔁 Find another person', 'ev:n'),
  });
}

/** Student side. Registered after the "must be an active student" gate. */
export function registerEventPlay(bot: Bot<Ctx>) {
  async function openEvent(ctx: Ctx) {
    const me = ctx.student!;
    const e = await currentEvent();
    if (!e) return ctx.reply('No event right now. Watch the club announcements!');
    const p = await getPlayer(e.id, me.id);
    if (!p) {
      return ctx.reply(
        `🎯 <b>${esc(e.name)}</b> is LIVE\n\nA hidden person from the club is waiting for you. Solve the puzzles for your course to learn who they are, then go and meet them.\n\n` +
          `You will only be paired with someone of your own gender. If you join, the person who solves their puzzle will see your name and batch.`,
        { ...H, reply_markup: new InlineKeyboard().text('🎮 Join and play now', `ev:j:${e.id}`) },
      );
    }
    if (p.finishedAt) return showReveal(ctx, me, e, p);
    await openAnswerWindow(p.id);
    return ctx.reply(puzzleText(e, p), H);
  }

  bot.command('event', openEvent);
  bot.hears(MENU.event, openEvent); // the "🎯 Event game" button under the chat box
  bot.hears(/^(?:🎯\s*)?event\s*game$/i, openEvent);

  // Everyone you found so far (the same list the app shows in Profile, under Friends).
  bot.command('meet', async (ctx) => {
    const rows = await meetups(ctx.student!);
    if (!rows.length) return ctx.reply('You have not found anyone yet. Solve an event game with /event to reveal someone.');
    return ctx.reply(`🤝 <b>People you can meet</b>\n${rows.map((r) => `• ${esc(r.name)} (batch ${r.batchYear} E.C.) · ${esc(r.eventName)}`).join('\n')}`, H);
  });

  // Another round: a new hidden person and a fresh puzzle set.
  bot.callbackQuery('ev:n', async (ctx) => {
    const r = await nextRound(ctx.student!);
    if (r.kind !== 'started') {
      return ctx.answerCallbackQuery({
        text: r.kind === 'nobody_left' ? 'You have met everyone who joined so far. Try again when more people join.' : 'Finish your current puzzle first.',
        show_alert: true,
      });
    }
    await ctx.answerCallbackQuery({ text: 'New person, new puzzle!' });
    const e = await currentEvent();
    if (e) await ctx.reply(puzzleText(e, r.player), H);
  });

  bot.callbackQuery(/^ev:j:(\d+)$/, async (ctx) => {
    const me = ctx.student!;
    const e = await currentEvent();
    if (!e || e.id !== Number(ctx.match[1])) return ctx.answerCallbackQuery({ text: 'This event is over.' });
    const r = await join(me, e);
    const msg: Record<string, string> = {
      joined: "You're in! Good luck 🍀",
      already: "You've already joined. Send /event to see your puzzle.",
      closed: 'This event is over.',
      no_context: 'Choose your course first with /context, then tap Join again.',
      inactive: 'Your account is not active yet.',
    };
    await ctx.answerCallbackQuery({ text: msg[r.kind]!, show_alert: r.kind !== 'joined' });
    if (r.kind === 'no_context') {
      const allTracks = await db.select().from(tracks).orderBy(tracks.id);
      if (allTracks.length) {
        const kb = new InlineKeyboard();
        for (const t of allTracks) kb.text(t.name, `t:${t.id}`).row();
        await ctx.reply('Pick your track and language first, then tap /event to join:', { reply_markup: kb });
      }
      return;
    }
    if (r.kind !== 'joined') return;

    await ctx.editMessageText(`✅ You joined "${e.name}".`).catch(() => {});
    await ctx.reply(puzzleText(e, r.player), H); // the game starts right now

    // Players who had already finished but had nobody to find: their person has arrived.
    for (const m of await revealsForMatched(r.matched)) {
      void ctx.api
        .sendMessage(m.telegramId, `🎉 <b>Your hidden person has arrived!</b>\n\n${revealText(m.name, m.batchYear, e.meetNote)}`, H)
        .catch(() => {});
    }
  });
}

/** Must be registered LAST so commands and menu buttons win over a plain-text answer. */
export function registerEventAnswers(bot: Bot<Ctx>) {
  bot.on('message:text', async (ctx, next) => {
    const me = ctx.student;
    if (!me || me.status !== 'active' || ctx.message.text.startsWith('/')) return next();
    const r = await submitAnswer(me, ctx.message.text);
    if (r.kind === 'none') return next();
    if (r.kind === 'slow') return ctx.reply('Slow down a little, then try again.');
    if (r.kind === 'wrong') return ctx.reply('❌ Not yet. Read it again and try once more.');
    const e = (await currentEvent())!;
    if (r.kind === 'next') {
      await ctx.reply('✅ Correct! Next stage:');
      return ctx.reply(puzzleText(e, r.player), H);
    }
    await showReveal(ctx, me, e, r.player);
    // Tell the hidden person that someone is looking for them (never who).
    const t = r.player.targetId ? await revealTarget(me, r.player) : null;
    if (t) {
      void ctx.api
        .sendMessage(t.telegramId, foundText(e))
        .catch(() => {});
    }
  });
}
