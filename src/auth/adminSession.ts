import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { isAdmin } from '../services/admins.js';
import { resolveAuthHeader, signScannerToken, verifyScannerToken } from './initData.js';

export const ADMIN_COOKIE = 'cc_admin';
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;
const LOCK_MS = 15 * 60_000;

type AttemptBucket = { count: number; firstAt: number; lockedUntil: number };
const loginAttempts = new Map<string, AttemptBucket>();

export function resetLoginRateLimits() {
  loginAttempts.clear();
}

export function clientIp(req: FastifyRequest): string {
  return req.ip || 'unknown';
}

export function checkLoginRateLimit(ip: string, now = Date.now()): { allowed: true } | { allowed: false; retryAfterSec: number } {
  const b = loginAttempts.get(ip);
  if (!b) return { allowed: true };
  if (b.lockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((b.lockedUntil - now) / 1000)) };
  }
  if (now - b.firstAt > WINDOW_MS) {
    loginAttempts.delete(ip);
  }
  return { allowed: true };
}

export function recordLoginFailure(ip: string, now = Date.now()) {
  const prev = loginAttempts.get(ip);
  if (!prev || now - prev.firstAt > WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAt: now, lockedUntil: 0 });
    return;
  }
  const count = prev.count + 1;
  const lockedUntil = count >= MAX_FAILURES ? now + LOCK_MS : 0;
  loginAttempts.set(ip, { count, firstAt: prev.firstAt, lockedUntil });
}

export function clearLoginFailures(ip: string) {
  loginAttempts.delete(ip);
}

/** Constant-time string comparison (hashes both inputs to fixed 32-byte digests to avoid length leaks). */
export function safeEqualText(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

export function verifyAdminPassword(username: string, password: string): boolean {
  if (!config.ADMIN_PASSWORD) return false;
  const userOk = safeEqualText(username, config.ADMIN_USERNAME);
  const passOk = safeEqualText(password, config.ADMIN_PASSWORD);
  return userOk && passOk;
}

export function readCookie(req: FastifyRequest, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function setAdminCookie(reply: FastifyReply, req: FastifyRequest, token: string, maxAgeSec = 12 * 3600) {
  const isHttps = req.protocol === 'https';
  const attrs = [
    `${ADMIN_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSec}`,
    isHttps ? 'Secure' : '',
  ].filter(Boolean);
  reply.header('Set-Cookie', attrs.join('; '));
}

export function clearAdminCookie(reply: FastifyReply, req: FastifyRequest) {
  setAdminCookie(reply, req, '', 0);
}

export function applyAdminSecurityHeaders(reply: FastifyReply) {
  reply.header('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  reply.header('Pragma', 'no-cache');
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
}

export function issueAdminSessionToken(username: string): string {
  return signScannerToken(username, config.SESSION_SECRET);
}

export type AdminIdentity = { username: string; telegramId?: number } | { forbidden: true } | null;

/**
 * Resolves an admin session from:
 * 1) HttpOnly signed cookie (`cc_admin`)
 * 2) `Authorization: sc <signedSessionToken>`
 * 3) `Authorization: tma <initData>` or `bearer <browserToken>` verified against `isAdmin(telegramId)`
 */
export async function resolveAdminRequest(req: FastifyRequest): Promise<AdminIdentity> {
  const cookieToken = readCookie(req, ADMIN_COOKIE);
  if (cookieToken) {
    const ok = verifyScannerToken(cookieToken, config.SESSION_SECRET);
    if (ok) return { username: ok.username };
  }

  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('sc ')) {
    const ok = verifyScannerToken(auth.slice(3), config.SESSION_SECRET);
    if (ok) return { username: ok.username };
  }

  const tgUser = resolveAuthHeader(auth, config.BOT_TOKEN);
  if (tgUser) {
    if (!(await isAdmin(tgUser.id))) return { forbidden: true };
    return { username: tgUser.username ? `@${tgUser.username}` : `tg-${tgUser.id}`, telegramId: tgUser.id };
  }

  return null;
}
