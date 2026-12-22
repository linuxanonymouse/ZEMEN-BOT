import { createHash } from 'node:crypto';
import { InlineKeyboard, InputFile, type Bot } from 'grammy';
import type { Ctx } from './bot.js';
import { signOneTimeAdminLink } from './auth/initData.js';
import { config, isOwner } from './config.js';
import { membersCsv, removeMember } from './services/adminDashboard.js';
import { addAdmin, isAdmin, listAdmins, removeAdmin, resolveTarget, setVerified } from './services/admins.js';
import { flaggedStudents, pendingVerification } from './services/flags.js';
import { GATED_FROM } from './services/badges.js';
import { retireQuestion, saveQuestion } from './services/questionAdmin.js';
import { describeIssues, parseTemplate, parseTemplates, QuestionItem, TEMPLATE } from './services/questionTemplate.js';
import { esc } from './util.js';

const H = { parse_mode: 'HTML' as const };
const WAIT_MS = 10 * 60_000;
const waiting = new Map<number, number>(); // admin telegram id -> expiry (ms)

/** Replaceable in tests. */
export const deps = { download: async (url: string): Promise<string> => (await fetch(url)).text() };

const ADMIN_HELP = `<b>Admin commands</b>
/addquestion — add one question (you fill in a short template)
/removequestion <code>id</code> — stop serving a question
Send a <b>.json or .txt file</b> — add many questions at once (.txt = the /addquestion format, questions separated by a line with ---; re-sending a file updates instead of duplicating)
/qr — new club QR code, /qr new — also revokes old codes
/approve <code>telegram_id</code> — approve a pending sign-up
/verify <code>id or @username</code> — in-person check passed: unlocks Platinum and above
/unverify <code>id or @username</code>
/pending — students waiting for a check
/flags — students worth a quick check (signal, not proof)
/stats — students and question pools
/removeuser <code>id or @username</code> — remove a user so they can sign up again
/dashboard — open admin dashboard
/scanner — open QR scanner web interface
/admins — list admins
/addadmin <code>id or @username</code> — owners only
/removeadmin <code>id or @username</code> — owners only\n\n<b>Event game (always on)</b>\n/newgame — make a new game (send it alone to see how)\n/games — list games\n/delgame <code>id</code> — hide a game · /gameon <code>id</code> — bring it back\n/eventnote <code>text</code> — where and when to meet\n/eventname <code>name</code> — rename the event\n/eventstats — numbers\n/approveall — activate anyone still waiting`;

async function saveFromTemplate(ctx: Ctx, text: string) {
  const entries = parseTemplates(text);
  if (!entries.length) {
    await ctx.reply('Could not read that:\n• Missing "language:" line.\n\nSend the corrected version, or /cancel.');
    return;
  }
  const ok: string[] = [];
  const problems: string[] = [];
  for (const en of entries) {
    const tag = entries.length > 1 ? `Question ${en.index}: ` : '';
    if (!en.item) { problems.push(...en.errors.map((e) => `${tag}${e}`)); continue; }
    const v = QuestionItem.safeParse(en.item);
    if (!v.success) { problems.push(...describeIssues(v.error).map((e) => `${tag}${e}`)); continue; }
    const r = await saveQuestion(v.data, { approve: true, source: 'admin' });
    if ('error' in r) problems.push(`${tag}${r.error}`);
    else ok.push(`#${r.id} ${r.language} L${v.data.difficulty}`);
  }
  if (!problems.length) waiting.delete(ctx.from!.id);
  const shown = problems.slice(0, 10).map((e) => `• ${e}`).join('\n');
  await ctx.reply(
    (ok.length ? `✅ Added ${ok.length}: ${ok.join(', ')}.\nRemove one with /removequestion id.\n` : '') +
      (problems.length ? `\n❌ Not added:\n${shown}\n\nFix those and send only them again, or /cancel.` : '\nSend /addquestion to add more.'),
  );
}

export function registerAdmin(bot: Bot<Ctx>) {
  // Only people who are admins ever get a reply from these commands.
  const guard = async (ctx: Ctx) => !!ctx.from && (await isAdmin(ctx.from.id));

  bot.command('admin', async (ctx) => {
    if (await guard(ctx)) await ctx.reply(ADMIN_HELP, H);
  });

  // The dashboard: who joined, with a QR code or the bot link, with name and batch.
  bot.command('dashboard', async (ctx) => {
    if (!(await guard(ctx))) return;
    const publicUrl = config.PUBLIC_URL;
    if (!publicUrl) return ctx.reply('The dashboard needs PUBLIC_URL (https://...) in .env.');
    const kb = new InlineKeyboard().webApp('📊 Open dashboard', `${publicUrl}/admin`);
    if (ctx.from && publicUrl.startsWith('https://')) {
      const tok = signOneTimeAdminLink(ctx.from.username ? `@${ctx.from.username}` : `tg-${ctx.from.id}`, config.SESSION_SECRET);
      kb.row().url('🌐 Open in Browser (5m one-time link)', `${publicUrl}/admin#auth=${tok}`);
    }
    await ctx.reply('Open the admin dashboard:', { reply_markup: kb });
  });

  // Web QR Scanner & Validator interface (opens in browser with a 5-min one-time login token or password login).
  bot.command('scanner', async (ctx) => {
    if (!(await guard(ctx))) return;
    const publicUrl = config.PUBLIC_URL;
    if (!publicUrl) return ctx.reply('The scanner needs PUBLIC_URL (https://...) in .env.');
    const tok = signOneTimeAdminLink(ctx.from?.username ? `@${ctx.from.username}` : `tg-${ctx.from?.id}`, config.SESSION_SECRET);
    const url = `${publicUrl}/admin?tab=scanner#auth=${tok}`;
    const kb = publicUrl.startsWith('https://')
      ? new InlineKeyboard().url('📷 Open QR Scanner (one-time link)', url)
      : undefined;
    await ctx.reply(`📷 <b>Member QR Scanner</b>\nTap below to open (expires in 5 minutes, single-use):`, {
      ...H,
      ...(kb ? { reply_markup: kb } : {}),
    });
  });

  // Everyone who joined, as a spreadsheet file.
  bot.command('members', async (ctx) => {
    if (!(await guard(ctx))) return;
    const { csv, count } = await membersCsv();
    await ctx.replyWithDocument(new InputFile(Buffer.from('\ufeff' + csv, 'utf8'), 'members.csv'), {
      caption: `${count} members: name, batch, how they joined (QR code or Bot link), gender, username, status, date.`,
    });
  });

  bot.command('addquestion', async (ctx) => {
    if (!(await guard(ctx))) return;
    const text = ctx.message?.text ?? '';
    if (text.trim().split('\n').length > 1) return saveFromTemplate(ctx, text);
    waiting.set(ctx.from!.id, Date.now() + WAIT_MS);
    await ctx.reply(
      `Copy this, change it, and send it back as one message. You can put many questions in one message: start each with a new \"language:\" line.\n"+" marks the correct option, "-" the wrong ones. Hints, tip and note are optional. The question can continue on the next lines (for code or a table). Level 1 is Bronze, 6 is Adamantium.\n\n<pre>${esc(TEMPLATE)}</pre>\nSend /cancel to stop.`,
      H,
    );
  });

  bot.command('cancel', async (ctx) => {
    if (!(await guard(ctx))) return;
    waiting.delete(ctx.from!.id);
    await ctx.reply('Cancelled.');
  });

  // The admin's next plain message is the filled-in template.
  bot.on('message:text', async (ctx, next) => {
    const id = ctx.from?.id;
    const until = id ? waiting.get(id) : undefined;
    if (!id || !until || ctx.message.text.startsWith('/')) return next();
    if (Date.now() > until) {
      waiting.delete(id);
      return next();
    }
    return saveFromTemplate(ctx, ctx.message.text);
  });

  bot.command('removequestion', async (ctx) => {
    if (!(await guard(ctx))) return;
    const id = Number(ctx.match.trim());
    if (!Number.isInteger(id) || id < 1) return ctx.reply('Usage: /removequestion <id>. The id is shown when you add a question.');
    const q = await retireQuestion(id);
    if (!q) return ctx.reply(`No question with id ${id}.`);
    return ctx.reply(`Removed: "${q.prompt.slice(0, 80)}". Students who already answered it keep their XP.`);
  });

  // Bulk add: admin sends a .json file (list of questions) or a .txt file (the /addquestion format, many questions, "---" between them).
  bot.on('message:document', async (ctx, next) => {
    if (!(await guard(ctx))) return next();
    const doc = ctx.message.document;
    const name = doc.file_name ?? '';
    const isTxt = /\.txt$/i.test(name);
    if (!isTxt && !/\.json$/i.test(name)) return ctx.reply('Send a .json or .txt file with questions, or use /addquestion for one question.');
    if ((doc.file_size ?? 0) > 2_000_000) return ctx.reply('That file is too large. The limit is 2 MB. Split it into two files.');
    let text: string;
    try {
      const file = await ctx.api.getFile(doc.file_id);
      text = await deps.download(`https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`);
    } catch {
      return ctx.reply('I could not download that file. Try again.');
    }
    // Each entry is either a ready item (json) or a template block (txt).
    let entries: { index: number; item?: unknown; errors: string[] }[];
    if (isTxt) {
      entries = parseTemplates(text);
      if (!entries.length) return ctx.reply('That file has no questions. Put "---" on its own line between questions.');
    } else {
      try {
        const json = JSON.parse(text);
        if (!Array.isArray(json)) throw new Error('not a list');
        entries = json.map((item, i) => ({ index: i + 1, item, errors: [] as string[] }));
      } catch {
        return ctx.reply('I could not read that file. It must be a JSON list of questions, like the sample in data/questions/sample.json.');
      }
    }
    await ctx.reply(`Adding ${entries.length} questions…`);
    let ok = 0;
    const problems: string[] = [];
    for (const en of entries) {
      // A question without an "id:" line gets a stable id from its text, so sending the same file twice updates instead of duplicating.
      if (isTxt && en.item && typeof en.item === 'object' && !(en.item as { external_id?: string }).external_id) {
        const it = en.item as { language?: string; prompt?: string };
        (en.item as { external_id?: string }).external_id = 'txt-' + createHash('sha1').update(`${it.language}|${it.prompt}`).digest('hex').slice(0, 12);
      }
      if (!en.item) { problems.push(`#${en.index}: ${en.errors.join('; ')}`); continue; }
      const v = QuestionItem.safeParse(en.item);
      if (!v.success) { problems.push(`#${en.index}: ${describeIssues(v.error).join('; ')}`); continue; }
      const r = await saveQuestion(v.data, { approve: true, source: 'admin' });
      if ('error' in r) problems.push(`#${en.index}: ${r.error}`);
      else ok++;
    }
    const shown = problems.slice(0, 8).map((p) => `• ${p}`).join('\n');
    return ctx.reply(
      `✅ Added ${ok} of ${entries.length} questions.${problems.length ? `\n\nProblems:\n${shown}${problems.length > 8 ? `\n…and ${problems.length - 8} more` : ''}` : ''}`,
    );
  });

  // ---- in-person checks + cheating review ----
  const verify = (name: 'verify' | 'unverify') =>
    bot.command(name, async (ctx) => {
      if (!(await guard(ctx))) return;
      if (!ctx.match.trim()) return ctx.reply(`Usage: /${name} <telegram id or @username>\nMeet the student, check they can solve questions without help, then /verify.`);
      const t = await resolveTarget(ctx.match);
      if ('error' in t) return ctx.reply(t.error);
      const r = await setVerified(t.telegramId, name === 'verify');
      if (!r) return ctx.reply(`${t.label} has not signed up.`);
      if (name === 'verify') bot.api.sendMessage(t.telegramId, `✅ You are verified. Your ${r.badge} badge is unlocked.`).catch(() => {});
      return ctx.reply(name === 'verify' ? `✅ ${r.name} verified. Badge: ${r.badge}.` : `${r.name} is no longer verified. Badge: ${r.badge}.`);
    });
  verify('verify');
  verify('unverify');

  bot.command('pending', async (ctx) => {
    if (!(await guard(ctx))) return;
    const rows = await pendingVerification();
    if (!rows.length) return ctx.reply(`Nobody is waiting. ${GATED_FROM} and above need /verify.`);
    return ctx.reply(`<b>Waiting for an in-person check</b>\n` + rows.slice(0, 25).map((r) => `• ${esc(r.name)}${r.username ? ` @${esc(r.username)}` : ''} · ${r.xp} XP · ${r.earned} · <code>${r.telegramId}</code>`).join('\n') + `\n\n/verify &lt;id&gt; after you meet them.`, H);
  });

  bot.command('flags', async (ctx) => {
    if (!(await guard(ctx))) return;
    const rows = await flaggedStudents();
    if (!rows.length) return ctx.reply('Nobody stands out right now.');
    return ctx.reply(`<b>Worth a quick check</b> (a signal, not proof)\n` + rows.slice(0, 15).map((r) => `• ${esc(r.name)}${r.username ? ` @${esc(r.username)}` : ''} · ${r.flag.level} · ${esc(r.flag.reasons.join(', '))} · <code>${r.telegramId}</code>`).join('\n'), H);
  });

  // ---- manage admins ----
  bot.command('admins', async (ctx) => {
    if (!(await guard(ctx))) return;
    const { owners, added } = await listAdmins();
    const lines = [
      '<b>Owners</b> (set in .env)',
      ...owners.map((o) => `• ${o}`),
      '',
      '<b>Admins</b> (added in the bot)',
      ...(added.length ? added.map((a) => `• ${a.telegramId}${a.username ? ` @${esc(a.username)}` : ''}`) : ['• none']),
    ];
    await ctx.reply(lines.join('\n'), H);
  });

  const manage = (name: 'addadmin' | 'removeadmin') =>
    bot.command(name, async (ctx) => {
      if (!(await guard(ctx))) return;
      if (!isOwner(ctx.from!.id)) return ctx.reply('Only owners can add or remove admins. Owners are the IDs in ADMIN_IDS in .env.');
      if (!ctx.match.trim()) return ctx.reply(`Usage: /${name} <telegram id or @username>`);
      const t = await resolveTarget(ctx.match);
      if ('error' in t) return ctx.reply(t.error);
      if (name === 'addadmin') {
        const r = await addAdmin(t, ctx.from!.id);
        if (r === 'owner') return ctx.reply(`${t.label} is already an owner.`);
        if (r === 'already') return ctx.reply(`${t.label} is already an admin.`);
        bot.api.sendMessage(t.telegramId, 'You are now an admin of CodeClub Arena. Send /admin to see what you can do.').catch(() => {});
        return ctx.reply(`✅ ${t.label} is now an admin.`);
      }
      const r = await removeAdmin(t);
      if (r === 'owner') return ctx.reply('Owners can only be removed by editing ADMIN_IDS in .env.');
      if (r === 'not_admin') return ctx.reply(`${t.label} is not an admin.`);
      return ctx.reply(`✅ ${t.label} is no longer an admin.`);
    });
  manage('addadmin');
  manage('removeadmin');

  bot.command('removeuser', async (ctx) => {
    if (!(await guard(ctx))) return;
    if (!ctx.match.trim()) return ctx.reply('Usage: /removeuser <telegram id or @username>');
    const t = await resolveTarget(ctx.match);
    if ('error' in t) return ctx.reply(t.error);
    const r = await removeMember(t.telegramId);
    if (!r) return ctx.reply(`${t.label} is not registered.`);
    bot.api
      .sendMessage(r.telegramId, '🔄 Your account was reset by a club admin.\n\nSend /start whenever you are ready to sign up again!')
      .catch(() => {});
    return ctx.reply(`🗑️ Removed ${esc(r.name)} (<code>${r.telegramId}</code>). They can now sign up again via /start.`, H);
  });
}
