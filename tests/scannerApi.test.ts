import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAuthHeader, signBrowserToken, signScannerToken, verifyBrowserToken, verifyScannerToken } from '../src/auth/initData.js';
import { parseScanInput } from '../src/services/memberQr.js';

const mockStudentRow = {
  id: 1,
  telegramId: 987654321,
  username: 'abebe',
  fullName: 'Abebe Bikila',
  batchYear: 2017,
  gender: 'male' as const,
  status: 'active' as const,
  xp: 620,
  badge: 'Silver',
  verifiedAt: null as Date | null,
  inviteId: 2,
  memberToken: 'tok_AbcDef1234567890_xyz',
  createdAt: new Date('2026-01-10T10:00:00Z'),
};

let dbResult: (typeof mockStudentRow)[] = [];

vi.mock('../src/config.js', () => ({
  config: {
    BOT_TOKEN: '123456:TEST_TOKEN',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'super-secret-password',
    SESSION_SECRET: 'test-session-secret-key',
    PUBLIC_URL: 'https://arena.example.com',
  },
  isOwner: (id: number) => id === 111,
}));

vi.mock('../src/db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => dbResult,
        }),
      }),
    }),
  },
}));

vi.mock('../src/services/admins.js', () => ({
  isAdmin: async (id: number) => id === 111,
  setVerified: vi.fn(async (id: number) => (id === 987654321 ? { name: 'Abebe Bikila', badge: 'Silver', changed: false } : null)),
}));

vi.mock('../src/services/adminDashboard.js', () => ({
  summary: async () => ({ total: 1, active: 1, pending: 0, banned: 0, verified: 0, qr: 1, link: 0, last24h: 1, last7d: 1, byBatch: [], qrCodes: [] }),
  members: async () => ({ total: 1, rows: [] }),
  membersCsv: async () => ({ csv: 'name\nAbebe\n', count: 1 }),
  setMemberStatus: vi.fn(async (id: number, status: string) => ({ id: 1, telegramId: id, name: 'Abebe Bikila', status })),
}));

vi.mock('../src/services/events.js', () => ({
  currentEvent: async () => ({ id: 1, name: 'Arena Hunt', status: 'live', meetNote: 'Hall A' }),
  eventStats: async () => [{ gender: 'male', joined: 2, paired: 2, finished: 1, waiting: 0 }],
  setEventName: async () => null,
  setMeetNote: async () => null,
  endEvent: async () => null,
}));

vi.mock('../src/services/flags.js', () => ({
  flaggedStudents: async () => [],
  pendingVerification: async () => [],
}));

vi.mock('../src/services/invites.js', () => ({
  INVITE_DAYS: 30,
  INVITE_USES: 2000,
  createInvite: async () => 'inv_token_123456789012',
  revokeAllInvites: async () => {},
}));

import { resetLoginRateLimits } from '../src/auth/adminSession.js';
import { registerAdminApi } from '../src/adminApi.js';
import { registerScannerApi } from '../src/scannerApi.js';

async function buildApp() {
  const a = Fastify();
  await registerAdminApi(a, () => 'Zemen_labs_bot');
  await registerScannerApi(a);
  return a;
}

describe('browser & scanner tokens', () => {
  it('signs and verifies browser fallback tokens for iOS Safari / in-app browser', () => {
    const now = Date.now();
    const tok = signBrowserToken({ id: 42, username: 'sara', firstName: 'Sara' }, '123456:TEST_TOKEN', 3600, now);
    expect(tok.startsWith('br.')).toBe(true);
    expect(verifyBrowserToken(tok, '123456:TEST_TOKEN', now + 1000)).toEqual({ id: 42, username: 'sara', firstName: 'Sara' });
    expect(resolveAuthHeader(`bearer ${tok}`, '123456:TEST_TOKEN')).toEqual({ id: 42, username: 'sara', firstName: 'Sara' });
    expect(verifyBrowserToken(tok, 'wrong-token', now)).toBeNull();
    expect(verifyBrowserToken(tok, '123456:TEST_TOKEN', now + 4000_000)).toBeNull();
  });

  it('signs and verifies scanner session tokens', () => {
    const now = Date.now();
    const tok = signScannerToken('admin', 'sec', 300, now);
    expect(verifyScannerToken(tok, 'sec', now + 1000)).toEqual({ username: 'admin' });
    expect(verifyScannerToken(tok, 'other', now)).toBeNull();
  });

  it('parses member QR payloads from URLs, CCA prefix, bare tokens, and Telegram IDs', () => {
    expect(parseScanInput('https://arena.example.com/scanner?token=tok_AbcDef1234567890_xyz')).toEqual({
      kind: 'token',
      token: 'tok_AbcDef1234567890_xyz',
    });
    expect(parseScanInput('CCA:tok_AbcDef1234567890_xyz')).toEqual({
      kind: 'token',
      token: 'tok_AbcDef1234567890_xyz',
    });
    expect(parseScanInput('tok_AbcDef1234567890_xyz')).toEqual({
      kind: 'token',
      token: 'tok_AbcDef1234567890_xyz',
    });
    expect(parseScanInput('987654321')).toEqual({ kind: 'telegramId', telegramId: 987654321 });
    expect(parseScanInput('bad!')).toBeNull();
  });
});

describe('hardened admin & scanner security + functionality', () => {
  beforeEach(() => {
    dbResult = [];
    resetLoginRateLimits();
  });

  it('leaks no admin info on unauthenticated /session and blocks every protected endpoint with 401 + no-store', async () => {
    const a = await buildApp();
    const sess = await a.inject({ url: '/api/admin/session' });
    expect(sess.statusCode).toBe(200);
    expect(sess.json()).toEqual({ authenticated: false });
    expect(sess.headers['cache-control']).toContain('no-store');
    expect(sess.headers['x-frame-options']).toBe('DENY');

    for (const [method, url] of [
      ['GET', '/api/admin/summary'],
      ['GET', '/api/admin/members'],
      ['GET', '/api/admin/members.csv'],
      ['GET', '/api/admin/review'],
      ['GET', '/api/admin/event'],
      ['POST', '/api/admin/invites'],
      ['POST', '/api/admin/verify/987654321'],
      ['POST', '/api/admin/members/987654321/status'],
      ['POST', '/api/scanner/validate'],
    ] as const) {
      const r = await a.inject({ method, url, payload: method === 'POST' ? {} : undefined });
      expect(r.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('rate-limits brute-force login attempts with 429', async () => {
    const a = await buildApp();
    for (let i = 0; i < 5; i++) {
      const r = await a.inject({ method: 'POST', url: '/api/admin/login', payload: { username: 'admin', password: 'wrong' } });
      expect(r.statusCode).toBe(401);
    }
    const locked = await a.inject({ method: 'POST', url: '/api/admin/login', payload: { username: 'admin', password: 'super-secret-password' } });
    expect(locked.statusCode).toBe(429);
    expect(locked.headers['retry-after']).toBeDefined();
  });

  it('authenticates valid admin cookie across admin dashboard, CSV, invites, event, and QR validation', async () => {
    const a = await buildApp();
    const ok = await a.inject({
      method: 'POST',
      url: '/api/admin/login',
      payload: { username: 'admin', password: 'super-secret-password' },
    });
    expect(ok.statusCode).toBe(200);
    const cookie = ok.headers['set-cookie'];
    const rawCookie = Array.isArray(cookie) ? cookie[0]! : cookie!;
    expect(rawCookie).toContain('HttpOnly');
    expect(rawCookie).toContain('SameSite=Strict');
    const cookieHeader = rawCookie.split(';')[0]!;

    expect((await a.inject({ url: '/api/admin/summary', headers: { cookie: cookieHeader } })).statusCode).toBe(200);
    expect((await a.inject({ url: '/api/admin/event', headers: { cookie: cookieHeader } })).json().event.name).toBe('Arena Hunt');
    expect((await a.inject({ url: '/api/admin/members.csv', headers: { cookie: cookieHeader } })).body).toContain('Abebe');

    const inv = await a.inject({ method: 'POST', url: '/api/admin/invites', headers: { cookie: cookieHeader }, payload: { revokeOld: false } });
    expect(inv.statusCode).toBe(200);
    expect(inv.json().link).toContain('https://t.me/Zemen_labs_bot?start=');

    dbResult = [mockStudentRow];
    const valid = await a.inject({
      method: 'POST',
      url: '/api/scanner/validate',
      headers: { cookie: cookieHeader },
      payload: { code: 'https://arena.example.com/scanner?token=tok_AbcDef1234567890_xyz' },
    });
    expect(valid.statusCode).toBe(200);
    expect(valid.json()).toMatchObject({
      valid: true,
      registered: true,
      status: 'active',
      member: { fullName: 'Abebe Bikila', batchYear: 2017 },
    });

    dbResult = [];
    const missing = await a.inject({
      method: 'POST',
      url: '/api/scanner/validate',
      headers: { cookie: cookieHeader },
      payload: { code: 'unknown_token_1234567890' },
    });
    expect(missing.statusCode).toBe(200);
    expect(missing.json()).toMatchObject({ valid: false, registered: false, status: 'not_found' });
  });

  it('allows login via bot-issued scanner token and verifying a member', async () => {
    const a = await buildApp();
    const tok = signScannerToken('tg-admin', 'test-session-secret-key');
    const login = await a.inject({ method: 'POST', url: '/api/scanner/login', payload: { token: tok } });
    expect(login.statusCode).toBe(200);
    const setCookie = login.headers['set-cookie'];
    const cookieHeader = (Array.isArray(setCookie) ? setCookie[0]! : setCookie!).split(';')[0]!;

    const ver = await a.inject({
      method: 'POST',
      url: '/api/scanner/verify/987654321',
      headers: { cookie: cookieHeader },
    });
    expect(ver.statusCode).toBe(200);
    expect(ver.json()).toMatchObject({ ok: true, name: 'Abebe Bikila' });
  });
});
