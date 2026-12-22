import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  applyAdminSecurityHeaders,
  checkLoginRateLimit,
  clearAdminCookie,
  clearLoginFailures,
  clientIp,
  isSameOriginRequest,
  issueAdminSessionToken,
  recordLoginFailure,
  resolveAdminRequest,
  setAdminCookie,
  verifyAdminPassword,
} from './auth/adminSession.js';
import { consumeOneTimeAdminLink } from './auth/initData.js';
import { config } from './config.js';
import { setVerified } from './services/admins.js';
import { members, membersCsv, removeMember, setMemberStatus, summary } from './services/adminDashboard.js';
import type { Notify } from './services/friends.js';
import { currentEvent, createEvent, endEvent, eventStats, pauseEvent, setEventName, setMeetNote, startEvent } from './services/events.js';
import { flaggedStudents, pendingVerification } from './services/flags.js';
import { createInvite, INVITE_DAYS, INVITE_USES, revokeAllInvites } from './services/invites.js';

const Query = z.object({
  source: z.enum(['all', 'qr', 'link']).default('all'),
  status: z.enum(['all', 'active', 'pending', 'banned']).default('all'),
  batch: z.coerce.number().int().min(1900).max(2100).optional(),
  q: z.string().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Admin dashboard API. Protected by:
 * - Rate-limited username/password login -> HttpOnly SameSite=Strict signed session cookie
 * - Or Telegram Mini App signed initData / bot-issued admin token (checked against isAdmin)
 * Every response carries Cache-Control: no-store and anti-framing headers.
 */
export async function registerAdminApi(app: FastifyInstance, getBotUsername?: () => string | undefined, notify?: Notify) {
  await app.register(
    async (api) => {
      api.addHook('onRequest', async (_req, reply) => {
        applyAdminSecurityHeaders(reply);
      });

      api.get('/session', async (req) => {
        const who = await resolveAdminRequest(req);
        if (!who || 'forbidden' in who) return { authenticated: false };
        return { authenticated: true, username: who.username };
      });

      api.post('/login', async (req, reply) => {
        const body = z
          .union([
            z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(200) }),
            z.object({ token: z.string().min(10).max(1024) }),
          ])
          .safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: 'Enter your username and password.' });

        const ip = clientIp(req);
        const limit = checkLoginRateLimit(ip);
        if (!limit.allowed) {
          reply.header('Retry-After', String(limit.retryAfterSec));
          return reply.code(429).send({ error: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` });
        }

        if ('token' in body.data) {
          const tok = body.data.token.trim();
          const sc = consumeOneTimeAdminLink(tok, config.SESSION_SECRET);
          if (sc) {
            clearLoginFailures(ip);
            const sessionTok = issueAdminSessionToken(sc.username);
            setAdminCookie(reply, req, sessionTok);
            return { ok: true, username: sc.username };
          }
          recordLoginFailure(ip);
          return reply.code(401).send({ error: 'Login link expired or already used.' });
        }

        if (!verifyAdminPassword(body.data.username, body.data.password)) {
          recordLoginFailure(ip);
          return reply.code(401).send({ error: 'Invalid credentials.' });
        }

        clearLoginFailures(ip);
        const sessionTok = issueAdminSessionToken(config.ADMIN_USERNAME);
        setAdminCookie(reply, req, sessionTok);
        return { ok: true, username: config.ADMIN_USERNAME };
      });

      api.post('/logout', async (req, reply) => {
        clearAdminCookie(reply, req);
        return { ok: true };
      });

      // Everything below requires verified admin identity + same-origin on cookie mutations.
      api.register(async (authed) => {
        authed.addHook('preHandler', async (req, reply) => {
          const who = await resolveAdminRequest(req);
          if (!who) return reply.code(401).send({ error: 'unauthorized' });
          if ('forbidden' in who) return reply.code(403).send({ error: 'not_admin' });
          if (who.viaCookie && req.method !== 'GET' && req.method !== 'HEAD' && !isSameOriginRequest(req)) {
            return reply.code(403).send({ error: 'csrf_blocked' });
          }
        });

        authed.get('/summary', async () => summary());

        authed.get('/review', async () => ({ flags: await flaggedStudents(), pending: await pendingVerification() }));

        authed.post('/verify/:telegramId', async (req, reply) => {
          const id = Number((req.params as { telegramId: string }).telegramId);
          if (!Number.isSafeInteger(id)) return reply.code(400).send({ error: 'bad_request' });
          const body = z.object({ verified: z.boolean().default(true) }).safeParse(req.body ?? {});
          const verified = body.success ? body.data.verified : true;
          const r = await setVerified(id, verified);
          return r ? { ok: true, ...r, verified } : reply.code(404).send({ error: 'not_found' });
        });

        authed.get('/members', async (req, reply) => {
          const p = Query.safeParse(req.query);
          if (!p.success) return reply.code(400).send({ error: 'bad_request' });
          const { source, status, ...rest } = p.data;
          return members({
            ...rest,
            source: source === 'all' ? undefined : source,
            ...(status && status !== 'all' ? { status } : {}),
          });
        });

        authed.get('/members.csv', async (_req, reply) => {
          const { csv } = await membersCsv();
          reply.header('Content-Type', 'text/csv; charset=utf-8');
          reply.header('Content-Disposition', 'attachment; filename="codeclub-members.csv"');
          return '\ufeff' + csv;
        });

        authed.post('/members/:telegramId/status', async (req, reply) => {
          const id = Number((req.params as { telegramId: string }).telegramId);
          if (!Number.isSafeInteger(id)) return reply.code(400).send({ error: 'bad_request' });
          const body = z.object({ status: z.enum(['active', 'banned']) }).safeParse(req.body);
          if (!body.success) return reply.code(400).send({ error: 'bad_request' });
          const r = await setMemberStatus(id, body.data.status);
          return r ? { ok: true, ...r } : reply.code(404).send({ error: 'not_found' });
        });

        authed.delete('/members/:telegramId', async (req, reply) => {
          const id = Number((req.params as { telegramId: string }).telegramId);
          if (!Number.isSafeInteger(id)) return reply.code(400).send({ error: 'bad_request' });
          const r = await removeMember(id);
          if (!r) return reply.code(404).send({ error: 'not_found' });
          notify?.(
            r.telegramId,
            '🔄 Your account was reset by a club admin.\n\nSend /start whenever you are ready to sign up again!',
          );
          return { ok: true, removed: r };
        });

        authed.post('/invites', async (req, reply) => {
          const body = z.object({ revokeOld: z.boolean().default(false) }).safeParse(req.body ?? {});
          if (!body.success) return reply.code(400).send({ error: 'bad_request' });
          if (body.data.revokeOld) await revokeAllInvites();
          const who = await resolveAdminRequest(req);
          const createdBy = who && !('forbidden' in who) && who.telegramId ? who.telegramId : 0;
          const token = await createInvite(createdBy);
          const uname = getBotUsername?.();
          const link = uname ? `https://t.me/${uname}?start=${token}` : `${config.PUBLIC_URL ?? ''}/signup?t=${token}`;
          const qrDataUrl = await QRCode.toDataURL(link, {
            width: 512,
            margin: 2,
            color: { dark: '#062B13', light: '#FFFFFF' },
          });
          return { ok: true, link, qrDataUrl, days: INVITE_DAYS, maxUses: INVITE_USES };
        });

        authed.get('/event', async () => {
          const e = await currentEvent();
          if (!e) return { event: null, stats: [] };
          const stats = await eventStats(e);
          return {
            event: { id: e.id, name: e.name, status: e.status, meetNote: e.meetNote },
            stats,
          };
        });

        authed.post('/event', async (req, reply) => {
          const body = z
            .object({
              action: z.enum(['create', 'start', 'pause', 'end']).optional(),
              name: z.string().trim().min(3).max(80).optional(),
              meetNote: z.string().trim().max(300).optional(),
              endRound: z.boolean().optional(),
            })
            .safeParse(req.body);
          if (!body.success) return reply.code(400).send({ error: 'bad_request' });

          const who = await resolveAdminRequest(req);
          const by = who && !('forbidden' in who) && who.telegramId ? who.telegramId : 0;

          if (body.data.action === 'create') {
            await createEvent(body.data.name || 'Arena Hunt', by, { status: 'open', meetNote: body.data.meetNote ?? '' });
          } else if (body.data.action === 'start') {
            const cur = await currentEvent();
            await startEvent(cur, by);
            if (body.data.name) await setEventName(body.data.name);
            if (body.data.meetNote !== undefined) await setMeetNote(body.data.meetNote);
          } else if (body.data.action === 'pause') {
            await pauseEvent();
          } else if (body.data.action === 'end' || body.data.endRound) {
            await endEvent();
          } else {
            if (body.data.name) await setEventName(body.data.name);
            if (body.data.meetNote !== undefined) await setMeetNote(body.data.meetNote);
          }

          const e = await currentEvent();
          const stats = e ? await eventStats(e) : [];
          return {
            ok: true,
            event: e ? { id: e.id, name: e.name, status: e.status, meetNote: e.meetNote } : null,
            stats,
          };
        });
      });
    },
    { prefix: '/api/admin' },
  );
}
