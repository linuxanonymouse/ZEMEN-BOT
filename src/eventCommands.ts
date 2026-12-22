import { InlineKeyboard, type Bot } from 'grammy';
import type { Ctx } from './bot.js';
import { signBrowserToken } from './auth/initData.js';
import { config } from './config.js';
import { db } from './db/client.js';
import { tracks, type Student } from './db/schema.js';
import { isAdmin } from './services/admins.js';
import { parseGame } from './services/eventPuzzles.js';
import { parseScanInput } from './services/memberQr.js';
import {
  createEvent,
  createGame,
  currentEvent,
  endEvent,
  eventStats,
  foundText,
  getPlayer,
  isTargetVerified,
  join,
  listGames,
  meetups,
  nextRound,
  openAnswerWindow,
  pauseEvent,
  puzzleText,
  revealsForMatched,
  revealTarget,
  setEventName,
  setGameActive,
  setMeetNote,
  startEvent,
  submitAnswer,
  targetClues,
  verifyTargetScan,
  type EventRow,
  type PlayerRow,
  type TargetClues,
} from './services/events.js';
import { MENU } from './menu.js';
import { cooldown, esc } from './util.js';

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
    const r = await createEvent(name, ctx.from!.id, { status: 'open' });
    if ('error' in r) return ctx.reply(r.error);
    return ctx.reply(
      `⏳ Event "${r.event.name}" created in <b>Coming Soon</b> mode.\n\n` +
        `• Set where and when to meet: /eventnote <text>\n` +
        `• Start it when ready: /startevent (or in the Admin Portal)\n` +
        `• Pause back to Coming Soon: /pauseevent\n` +
        `• Finish it: /endevent`,
      H,
    );
  });

  bot.command('eventnote', async (ctx) => {
    if (!(await guard(ctx))) return;
    const note = ctx.match.trim();
    if (!note) return ctx.reply('Usage: /eventnote <where and when to meet>\nExample: /eventnote Cafeteria, 4:00 PM');
    const e = await setMeetNote(note);
    return ctx.reply(e ? `📍 Meet-up note saved: ${note}` : 'No event scheduled. Create one with /newevent.');
  });

  bot.command('startevent', async (ctx) => {
    if (!(await guard(ctx))) return;
    const cur = await currentEvent();
    const r = await startEvent(cur, ctx.from!.id);
    if ('error' in r) return ctx.reply(r.error);
    return ctx.reply(`🚀 "${r.event.name}" is LIVE now! Students can join with /event or the Mini App Event tab.`);
  });

  bot.command('pauseevent', async (ctx) => {
    if (!(await guard(ctx))) return;
    const e = await pauseEvent();
    return ctx.reply(e ? `⏸ "${e.name}" is back in Coming Soon mode.` : 'No active event.');
  });

  bot.command('endevent', async (ctx) => {
    if (!(await guard(ctx))) return;
    const e = await endEvent();
    return ctx.reply(e ? `🏁 "${e.name}" is finished. Students will see Coming Soon until the next event is started.` : 'No event running.');
  });

  bot.command('eventstats', async (ctx) => {
    if (!(await guard(ctx))) return;
    const e = await currentEvent();
    if (!e) return ctx.reply('No event scheduled right now (Coming Soon).');
    const rows = await eventStats(e);
    const line = (g: 'male' | 'female', label: string) => {
      const r = rows.find((x) => x.gender === g);
      return `${label}: joined ${r?.joined ?? 0}, paired ${r?.paired ?? 0}, waiting ${r?.waiting ?? 0}, solved ${r?.finished ?? 0}, QR-verified ${r?.verified ?? 0}`;
    };
    return ctx.reply(`Event "${e.name}" (${e.status})\n${line('male', 'Men')}\n${line('female', 'Women')}${e.meetNote ? `\n📍 ${e.meetNote}` : ''}`);
  });
}

const clueLines = (c: TargetClues, note: string) =>
  `• Batch: <b>${c.batchYear} E.C.</b>\n` +
  `• Track: <b>${esc(c.track)}${c.language ? ` (${esc(c.language)})` : ''}</b>\n` +
  `• Badge: <b>${esc(c.badge)}</b>\n` +
  (note ? `📍 ${esc(note)}\n` : '');

const WAIT_TEXT =
  '🎉 <b>You solved everything!</b>\n\nBut nobody else of your group has joined yet, so your hidden person is not here yet. I will message you with clues the moment they join.';

function scanKeyboard(student?: Pick<Student, 'telegramId' | 'username' | 'fullName'>) {
  const kb = new InlineKeyboard();
  if (config.PUBLIC_URL) {
    const url = `${config.PUBLIC_URL}/app?tab=event`;
    kb.webApp('📷 Scan Their QR Pass', url);
    if (student && config.PUBLIC_URL.startsWith('https://')) {
      const tok = signBrowserToken({ id: student.telegramId, username: student.username ?? undefined, firstName: student.fullName }, config.BOT_TOKEN);
      kb.row().url('🌐 Open Scanner (Browser)', `${url}#auth=${tok}`);
    }
    kb.row();
  }
  kb.text('⌨️ Enter QR Token', 'ev:scan');
  return kb;
}

async function handleScanVerification(ctx: Ctx, me: Student, code: string) {
  if (!cooldown(`evscan:${me.id}`, 1500)) return ctx.reply('Slow down a little before scanning again.');
  const r = await verifyTargetScan(me, code);
  if (r.kind === 'no_event') return ctx.reply('No live event is running right now.');
  if (r.kind === 'invalid_qr') return ctx.reply('Invalid QR code or token format. Scan their Profile QR Pass or send /scan <token>.');
  if (r.kind === 'not_ready') return ctx.reply('Solve your event puzzles first using /event.');
  if (r.kind === 'already_verified') return ctx.reply('You already verified this person! Tap /event to continue to the next person.');
  if (r.kind === 'wrong_person') return ctx.reply('❌ Not your hidden person! Check the clues and keep looking.');
  if (r.kind !== 'verified') return;

  void ctx.api
    .sendMessage(
      r.target.telegramId,
      `🤝 You were just found & verified via QR scan!\n+${r.targetXpGain} XP Networking Bonus earned!\n\nYour Profile QR Pass has automatically refreshed to a new code so you can keep networking. (/myqr)`,
    )
    .catch(() => {});

  return ctx.reply(
    `✅ <b>Verified! You found ${esc(r.target.name)}</b> (batch ${r.target.batchYear} E.C.)!\n` +
      `🎉 <b>+${r.xpGain} XP</b> Networking Bonus earned by both of you!\n\n` +
      `Their Profile QR Pass has refreshed automatically. Ready to meet your next person?`,
    { ...H, reply_markup: new InlineKeyboard().text('🔁 Continue to next person', 'ev:n') },
  );
}

async function showHuntOrReveal(ctx: Ctx, me: Student, event: EventRow, p: PlayerRow) {
  if (!p.targetId) return ctx.reply(WAIT_TEXT, H);
  if (isTargetVerified(p)) {
    const t = await revealTarget(me, p);
    if (!t) return ctx.reply('That person is no longer available. Ask an admin.');
    return ctx.reply(
      `✅ <b>Verified! You found ${esc(t.name)}</b> (batch ${t.batchYear} E.C.).\n\nReady to network with someone else?`,
      { ...H, reply_markup: new InlineKeyboard().text('🔁 Continue to next person', 'ev:n') },
    );
  }
  const clues = await targetClues(me, p);
  if (!clues) return ctx.reply('That person is no longer available. Ask an admin.');
  return ctx.reply(
    `🕵️ <b>Puzzle Solved! Now find your hidden person in person!</b>\n\n` +
      `<b>Clues (no name — go network &amp; ask!):</b>\n${clueLines(clues, event.meetNote)}\n` +
      `When you find them, tap <b>📷 Scan Their QR Pass</b> below (or paste their QR token right here) to validate and earn <b>+50 XP</b> each!`,
    { ...H, reply_markup: scanKeyboard(me) },
  );
}

/** Student side. Registered after the "must be an active student" gate. */
export function registerEventPlay(bot: Bot<Ctx>) {
  async function openEvent(ctx: Ctx) {
    const me = ctx.student!;
    const e = await currentEvent();
    if (!e || e.status !== 'live') {
      return ctx.reply(
        `⏳ <b>${esc(e?.name ?? 'Club Event Hunt')} — Coming Soon</b>\n\n` +
          `The event game has not started yet. An admin will launch it soon — stay tuned!` +
          (e?.meetNote ? `\n\n📍 ${esc(e.meetNote)}` : ''),
        H,
      );
    }
    const p = await getPlayer(e.id, me.id);
    if (!p) {
      return ctx.reply(
        `🎯 <b>${esc(e.name)}</b> is LIVE\n\nA hidden person from the club is waiting for you. Solve the puzzles to get clues, find them in person, and scan their Profile QR Pass to connect!\n\n` +
          `You will only be paired with someone of your own gender.`,
        { ...H, reply_markup: new InlineKeyboard().text('🎮 Join and play now', `ev:j:${e.id}`) },
      );
    }
    if (p.finishedAt) return showHuntOrReveal(ctx, me, e, p);
    await openAnswerWindow(p.id);
    return ctx.reply(puzzleText(e, p), H);
  }

  bot.command('event', openEvent);
  bot.hears(MENU.event, openEvent);
  bot.hears(/^(?:🎯\s*)?event\s*game$/i, openEvent);

  bot.command('scan', async (ctx) => {
    const me = ctx.student!;
    const code = ctx.match.trim();
    if (!code) {
      return ctx.reply('Tap below to open the camera QR scanner in the Event Game, or paste their QR token directly here:', {
        reply_markup: scanKeyboard(me),
      });
    }
    return handleScanVerification(ctx, me, code);
  });

  bot.callbackQuery('ev:scan', async (ctx) => {
    await ctx.answerCallbackQuery();
    return ctx.reply('Send or paste the person’s Profile QR Pass token (or run /scan <token>) right here to validate and earn +50 XP!');
  });

  // Everyone you found & QR-verified so far (same gender only).
  bot.command('meet', async (ctx) => {
    const rows = await meetups(ctx.student!);
    if (!rows.length) return ctx.reply('You have not verified anyone yet. Solve /event puzzles and scan their QR pass!');
    return ctx.reply(`🤝 <b>People you verified &amp; met</b>\n${rows.map((r) => `• ${esc(r.name)} (batch ${r.batchYear} E.C.) · ${esc(r.eventName)}`).join('\n')}`, H);
  });

  bot.callbackQuery('ev:n', async (ctx) => {
    const r = await nextRound(ctx.student!);
    if (r.kind !== 'started') {
      const msg =
        r.kind === 'nobody_left'
          ? 'You have met everyone who joined so far. Try again when more people join.'
          : r.kind === 'not_verified'
            ? 'Find your hidden person and scan their QR pass first!'
            : r.kind === 'no_event'
              ? 'The event is not live right now.'
              : 'Finish your current puzzle first.';
      return ctx.answerCallbackQuery({ text: msg, show_alert: true });
    }
    await ctx.answerCallbackQuery({ text: 'New person, new puzzle!' });
    const e = await currentEvent();
    if (e) await ctx.reply(puzzleText(e, r.player), H);
  });

  bot.callbackQuery(/^ev:j:(\d+)$/, async (ctx) => {
    const me = ctx.student!;
    const e = await currentEvent();
    if (!e || e.id !== Number(ctx.match[1]) || e.status !== 'live') {
      return ctx.answerCallbackQuery({ text: 'This event is not live yet (Coming Soon).', show_alert: true });
    }
    const r = await join(me, e);
    const msg: Record<string, string> = {
      joined: "You're in! Good luck 🍀",
      already: "You've already joined. Send /event to see your puzzle.",
      closed: 'This event is over.',
      not_started: 'Coming Soon — wait for an admin to start the event.',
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
    await ctx.reply(puzzleText(e, r.player), H);

    // Players who had already finished waiting for a match: send CLUES ONLY (no name) + Scan QR buttons.
    for (const m of await revealsForMatched(r.matched)) {
      void ctx.api
        .sendMessage(
          m.telegramId,
          `🎉 <b>Your hidden person has arrived!</b>\n\n<b>Clues to find them:</b>\n${clueLines(m.clues, e.meetNote)}\nFind them in person and scan their Profile QR Pass to earn <b>+50 XP</b> each!`,
          { ...H, reply_markup: scanKeyboard({ telegramId: m.telegramId, username: null, fullName: '' }) },
        )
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
    if (r.kind === 'none') {
      // If player is in hunt state and pasted a QR token/URL directly in chat, validate it.
      const parsed = parseScanInput(ctx.message.text);
      if (parsed?.kind === 'token') {
        const e = await currentEvent();
        const p = e && e.status === 'live' ? await getPlayer(e.id, me.id) : null;
        if (p && p.finishedAt && p.targetId && !isTargetVerified(p)) {
          return handleScanVerification(ctx, me, ctx.message.text);
        }
      }
      return next();
    }
    if (r.kind === 'slow') return ctx.reply('Slow down a little, then try again.');
    if (r.kind === 'wrong') return ctx.reply('❌ Not yet. Read it again and try once more.');
    const e = (await currentEvent())!;
    if (r.kind === 'next') {
      await ctx.reply('✅ Correct! Next stage:');
      return ctx.reply(puzzleText(e, r.player), H);
    }
    await showHuntOrReveal(ctx, me, e, r.player);
    const t = r.player.targetId ? await revealTarget(me, r.player) : null;
    if (t) {
      void ctx.api.sendMessage(t.telegramId, foundText(e)).catch(() => {});
    }
  });
}
