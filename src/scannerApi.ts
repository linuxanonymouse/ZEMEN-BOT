import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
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
import { db } from './db/client.js';
import { students } from './db/schema.js';
import { setVerified } from './services/admins.js';
import { levelForXp } from './services/badges.js';
import { parseScanInput } from './services/memberQr.js';

export async function registerScannerApi(app: FastifyInstance) {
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
        if (!body.success) return reply.code(400).send({ error: 'Enter username and password.' });

        const ip = clientIp(req);
        const limit = checkLoginRateLimit(ip);
        if (!limit.allowed) {
          reply.header('Retry-After', String(limit.retryAfterSec));
          return reply.code(429).send({ error: `Too many failed attempts. Try again in ${Math.ceil(limit.retryAfterSec / 60)} min.` });
        }

        if ('token' in body.data) {
          const verified = consumeOneTimeAdminLink(body.data.token.trim(), config.SESSION_SECRET);
          if (!verified) {
            recordLoginFailure(ip);
            return reply.code(401).send({ error: 'Login link expired or already used. Run /scanner in the bot for a new one.' });
          }
          clearLoginFailures(ip);
          const sessionTok = issueAdminSessionToken(verified.username);
          setAdminCookie(reply, req, sessionTok);
          return { ok: true, username: verified.username };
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

      api.post('/validate', async (req, reply) => {
        const who = await resolveAdminRequest(req);
        if (!who) return reply.code(401).send({ error: 'unauthorized' });
        if ('forbidden' in who) return reply.code(403).send({ error: 'not_admin' });
        if (who.viaCookie && !isSameOriginRequest(req)) return reply.code(403).send({ error: 'csrf_blocked' });

        const body = z.object({ code: z.string().trim().min(1).max(512) }).safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: 'bad_request' });

        const parsed = parseScanInput(body.data.code);
        if (!parsed) {
          return {
            valid: false,
            registered: false,
            status: 'invalid_code',
            message: 'Unrecognized QR code or token format.',
          };
        }

        const [s] = await db
          .select()
          .from(students)
          .where(parsed.kind === 'token' ? eq(students.memberToken, parsed.token) : eq(students.telegramId, parsed.telegramId))
          .limit(1);

        if (!s) {
          return {
            valid: false,
            registered: false,
            status: 'not_found',
            message: 'Not registered — no matching member found.',
          };
        }

        return {
          valid: s.status === 'active',
          registered: true,
          status: s.status,
          message:
            s.status === 'active'
              ? 'Registered & active member'
              : s.status === 'pending'
                ? 'Registered, pending approval'
                : 'Account is banned',
          member: {
            id: s.id,
            telegramId: s.telegramId,
            fullName: s.fullName,
            username: s.username,
            batchYear: s.batchYear,
            gender: s.gender,
            badge: s.badge,
            xp: s.xp,
            level: levelForXp(s.xp),
            verified: !!s.verifiedAt,
            source: s.inviteId ? 'qr' : 'link',
            joinedAt: s.createdAt.toISOString(),
          },
        };
      });

      api.post('/verify/:telegramId', async (req, reply) => {
        const who = await resolveAdminRequest(req);
        if (!who) return reply.code(401).send({ error: 'unauthorized' });
        if ('forbidden' in who) return reply.code(403).send({ error: 'not_admin' });
        if (who.viaCookie && !isSameOriginRequest(req)) return reply.code(403).send({ error: 'csrf_blocked' });
        const id = Number((req.params as { telegramId: string }).telegramId);
        if (!Number.isSafeInteger(id)) return reply.code(400).send({ error: 'bad_request' });
        const r = await setVerified(id, true);
        return r ? { ok: true, ...r } : reply.code(404).send({ error: 'not_found' });
      });
    },
    { prefix: '/api/scanner' },
  );
}
