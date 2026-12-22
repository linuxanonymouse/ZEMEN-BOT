import { createHmac } from 'node:crypto';
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const admins = new Set<number>([111]);
vi.mock('../src/services/admins.js', () => ({ isAdmin: async (id: number) => admins.has(id) }));
vi.mock('../src/services/adminDashboard.js', () => ({
  summary: async () => ({ total: 3, qr: 2, link: 1, last24h: 1, last7d: 3, byBatch: [], qrCodes: [] }),
  members: vi.fn(async (f: unknown) => ({ total: 1, rows: [], echo: f })),
  removeMember: vi.fn(async (id: number) => (id === 444 ? null : { id: 9, telegramId: id, name: 'Test User' })),
}));

import { registerAdminApi } from '../src/adminApi.js';
import { members, removeMember } from '../src/services/adminDashboard.js';

const TOKEN = '123456:TEST_TOKEN'; // same as vitest.config.ts

/** Builds Telegram-signed initData exactly like Telegram does. */
function initData(userId: number) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: userId, username: 'x' }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  p.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return p.toString();
}

async function app() {
  const a = Fastify();
  await registerAdminApi(a);
  return a;
}

describe('admin dashboard API access', () => {
  beforeEach(() => {
    vi.mocked(members).mockClear();
    vi.mocked(removeMember).mockClear();
  });

  it('rejects requests without Telegram login', async () => {
    const r = await (await app()).inject({ url: '/api/admin/summary' });
    expect(r.statusCode).toBe(401);
  });
  it('rejects a forged login', async () => {
    const r = await (await app()).inject({ url: '/api/admin/members', headers: { authorization: 'tma user=%7B%22id%22%3A111%7D&hash=' + '0'.repeat(64) } });
    expect(r.statusCode).toBe(401);
  });
  it('rejects a real Telegram user who is not an admin', async () => {
    const r = await (await app()).inject({ url: '/api/admin/members', headers: { authorization: 'tma ' + initData(222) } });
    expect(r.statusCode).toBe(403);
    expect(members).not.toHaveBeenCalled();
  });
  it('lets an admin read the summary and members, and passes the filters through', async () => {
    const a = await app();
    const h = { authorization: 'tma ' + initData(111) };
    expect((await a.inject({ url: '/api/admin/summary', headers: h })).json().total).toBe(3);
    const r = await a.inject({ url: '/api/admin/members?source=qr&batch=2018&q=abel&limit=10&offset=20', headers: h });
    expect(r.statusCode).toBe(200);
    expect(members).toHaveBeenCalledWith({ source: 'qr', batch: 2018, q: 'abel', limit: 10, offset: 20 });
  });
  it('"all" means no source filter, and bad input is a 400', async () => {
    const a = await app();
    const h = { authorization: 'tma ' + initData(111) };
    await a.inject({ url: '/api/admin/members?source=all', headers: h });
    expect(vi.mocked(members).mock.calls[0]![0]!.source).toBeUndefined();
    expect((await a.inject({ url: '/api/admin/members?source=hack', headers: h })).statusCode).toBe(400);
    expect((await a.inject({ url: '/api/admin/members?limit=9999', headers: h })).statusCode).toBe(400);
  });
  it('allows an admin to remove a member so they can sign up again', async () => {
    const a = await app();
    const h = { authorization: 'tma ' + initData(111) };
    expect((await a.inject({ method: 'DELETE', url: '/api/admin/members/555', headers: { authorization: 'tma ' + initData(222) } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'DELETE', url: '/api/admin/members/not-a-number', headers: h })).statusCode).toBe(400);
    expect((await a.inject({ method: 'DELETE', url: '/api/admin/members/444', headers: h })).statusCode).toBe(404);
    const ok = await a.inject({ method: 'DELETE', url: '/api/admin/members/555', headers: h });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true, removed: { id: 9, telegramId: 555, name: 'Test User' } });
    expect(removeMember).toHaveBeenCalledWith(555);
  });
});
