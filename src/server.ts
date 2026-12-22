import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import { InputFile, webhookCallback, type Bot } from 'grammy';
import { z } from 'zod';
import { verifyBrowserToken, verifyInitData } from './auth/initData.js';
import { config } from './config.js';
import { db } from './db/client.js';
import { students } from './db/schema.js';
import { eq } from 'drizzle-orm';
import { consumeInvite, findValidInvite } from './services/invites.js';
import { newMemberToken, renderMemberQr } from './services/memberQr.js';
import { TERMS_DOCUMENT, TERMS_VERSION } from './services/terms.js';
import { cooldown, esc } from './util.js';
import type { Ctx } from './bot.js';
import { mainMenu } from './menu.js';
import { registerAdminApi } from './adminApi.js';
import { registerApi } from './api.js';
import { registerScannerApi } from './scannerApi.js';
import { makeNotify } from './notify.js';

const signupSchema = z.object({
  initData: z.string().min(10).optional(),
  browserToken: z.string().min(10).optional(),
  token: z.string().min(20).max(64).optional(), // missing = open sign-up
  fullName: z.string().trim().min(2).max(60),
  batchYear: z.number().int().min(config.BATCH_YEARS.min).max(config.BATCH_YEARS.max),
  gender: z.enum(['male', 'female']),
  showName: z.boolean().default(true),
  allowDm: z.boolean().default(false),
  acceptTerms: z.literal(true),
  acceptPartnerTerms: z.literal(true),
  acceptSponsorTerms: z.literal(true),
});

export async function createServer(bot: Bot<Ctx>) {
  const app = Fastify({ logger: true, bodyLimit: 100_000, trustProxy: true });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
    if (req.protocol === 'https') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  });

  const appCsp =
    "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org";
  const adminCsp =
    "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

  await app.register(fastifyStatic, {
    root: path.resolve('webapp'),
    prefix: '/static/',
    setHeaders: (reply) => {
      reply.header('Cache-Control', 'no-cache');
    },
  });

  app.get('/', async () => ({ ok: true, name: 'CodeClub Arena' }));
  app.get('/health', async () => ({ ok: true }));
  app.get('/api/batch-years', async () => config.BATCH_YEARS);
  app.get('/api/terms', async () => TERMS_DOCUMENT);
  app.get('/api/bot-info', async () => ({
    botUsername: bot.botInfo?.username ?? null,
    openSignup: config.OPEN_SIGNUP,
  }));
  app.get('/terms', (_req, reply) =>
    reply.header('Cache-Control', 'no-cache').header('Content-Security-Policy', appCsp).sendFile('terms.html'),
  );
  app.get('/signup', (_req, reply) =>
    reply.header('Cache-Control', 'no-cache').header('Content-Security-Policy', appCsp).sendFile('signup.html'),
  );
  app.get('/app', (_req, reply) =>
    reply.header('Cache-Control', 'no-cache').header('Content-Security-Policy', appCsp).sendFile('app/index.html'),
  );
  app.get('/admin', (_req, reply) =>
    reply
      .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
      .header('X-Frame-Options', 'DENY')
      .header('Content-Security-Policy', adminCsp)
      .sendFile('admin/index.html'),
  );
  app.get('/scanner', (_req, reply) =>
    reply
      .header('Cache-Control', 'no-store, no-cache, must-revalidate, private')
      .header('X-Frame-Options', 'DENY')
      .header('Content-Security-Policy', adminCsp)
      .sendFile('scanner/index.html'),
  );
  const notify = makeNotify(bot);
  await registerApi(app, notify);
  await registerAdminApi(app, () => bot.botInfo?.username, notify);
  await registerScannerApi(app);

  // Telegram -> bot (verified by secret token header)
  // Only in webhook mode: grammY refuses long polling once webhookCallback has been created.
  if (config.PUBLIC_URL) {
    const handleUpdate = webhookCallback(bot, 'fastify', { secretToken: config.WEBHOOK_SECRET });
    app.post('/webhook', async (req, reply) => {
      await handleUpdate(req, reply);
      return reply; // tell Fastify the response was already sent by the adapter
    });
  }

  app.post('/api/signup', async (req, reply) => {
    if (!cooldown(`ip:${req.ip}`, 1000)) return reply.code(429).send({ error: 'Too fast. Try again in a moment.' });
    const body = signupSchema.safeParse(req.body);
    if (!body.success) {
      const termsMissing = body.error.issues.some((i) =>
        i.path.includes('acceptTerms') || i.path.includes('acceptPartnerTerms') || i.path.includes('acceptSponsorTerms'),
      );
      return reply.code(400).send({
        error: termsMissing
          ? 'You must read and agree to ALL Terms & Agreements (Platform Terms, Partner Data Sharing & Terms, and Event Sponsor Terms) to join.'
          : 'Please fill in every field correctly.',
      });
    }

    // Identity comes ONLY from the signed initData or bot-signed browserToken.
    const user = body.data.initData
      ? verifyInitData(body.data.initData, config.BOT_TOKEN)
      : body.data.browserToken
        ? verifyBrowserToken(body.data.browserToken, config.BOT_TOKEN)
        : null;
    if (!user) return reply.code(401).send({ error: 'Could not verify your Telegram account. Reopen sign-up from the bot.' });
    if (!cooldown(user.id, 2000)) return reply.code(429).send({ error: 'Too fast. Try again in a moment.' });

    const invite = body.data.token ? await findValidInvite(body.data.token) : null;
    if (body.data.token && !invite) return reply.code(410).send({ error: 'This invite expired. Ask an admin for a new QR code.' });
    if (!invite && !config.OPEN_SIGNUP) return reply.code(403).send({ error: 'Sign-up needs the club QR code. Ask an admin.' });

    const [existing] = await db.select({ id: students.id }).from(students).where(eq(students.telegramId, user.id));
    if (existing) return reply.code(409).send({ error: 'You are already registered.' });

    // Every new member is active at once: there is no admin approval step any more.
    const status = 'active' as const;
    const memberToken = newMemberToken();
    try {
      await db.transaction(async (tx) => {
        if (invite && !(await consumeInvite(tx, invite.id))) throw new Error('invite_exhausted');
        await tx.insert(students).values({
          telegramId: user.id,
          username: user.username ?? null,
          fullName: body.data.fullName,
          batchYear: body.data.batchYear,
          gender: body.data.gender,
          status,
          privacyShowName: body.data.showName,
          privacyAllowDm: body.data.allowDm,
          inviteId: invite?.id ?? null,
          memberToken,
          termsAcceptedAt: new Date(),
          termsVersion: TERMS_VERSION,
        });
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (msg === 'invite_exhausted') return reply.code(410).send({ error: 'This invite has no uses left.' });
      if (/duplicate key|unique/i.test(msg)) return reply.code(409).send({ error: 'You are already registered.' });
      req.log.error(e);
      return reply.code(500).send({ error: 'Something went wrong. Try again.' });
    }

    const qr = await renderMemberQr(memberToken);

    // Fire-and-forget: send welcome + personal QR pass to Telegram chat.
    void bot.api
      .sendPhoto(user.id, new InputFile(qr.png, 'club-pass-qr.png'), {
        caption:
          `🎉 <b>Welcome to CodeClub Arena, ${esc(body.data.fullName)}!</b>\n\n` +
          `Here is your personal Club QR Pass.\nToken: <code>${esc(memberToken)}</code>\n\n` +
          `Use /context to pick what to learn, /next for a question, or /myqr anytime to view this pass.`,
        parse_mode: 'HTML',
        reply_markup: mainMenu,
      })
      .catch(() =>
        bot.api
          .sendMessage(
            user.id,
            '🎉 You are in! Use /context to choose what to learn, then /next for your first question. /myqr shows your Club QR Pass.',
            { reply_markup: mainMenu },
          )
          .catch((e) => req.log.warn({ err: e }, 'welcome DM failed')),
      );
    return { ok: true, status, memberToken, qrPayload: qr.payload, qrDataUrl: qr.dataUrl };
  });

  return app;
}
