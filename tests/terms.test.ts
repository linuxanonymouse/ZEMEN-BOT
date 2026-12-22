import { createHmac } from 'node:crypto';
import type { Bot } from 'grammy';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TERMS_DOCUMENT, TERMS_VERSION } from '../src/services/terms.js';

vi.mock('../src/config.js', () => ({
  config: {
    BOT_TOKEN: '123456:TEST_TOKEN',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'test-password',
    SESSION_SECRET: 'test-session-secret-key',
    PUBLIC_URL: 'https://arena.example.com',
    OPEN_SIGNUP: true,
    BATCH_YEARS: { min: 2014, max: 2019 },
    WEBHOOK_SECRET: 'wh_secret',
    ADMIN_IDS: [],
  },
  isOwner: () => false,
}));

const insertedValues: unknown[] = [];

vi.mock('../src/db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => [],
      }),
    }),
    transaction: async (fn: (tx: unknown) => Promise<void>) => {
      const tx = {
        insert: () => ({
          values: async (v: unknown) => {
            insertedValues.push(v);
          },
        }),
      };
      await fn(tx);
    },
  },
}));

vi.mock('../src/services/invites.js', () => ({
  INVITE_DAYS: 30,
  INVITE_USES: 2000,
  findValidInvite: async () => null,
  consumeInvite: async () => null,
  createInvite: async () => 'inv_1',
  revokeAllInvites: async () => {},
}));

import { createServer } from '../src/server.js';
import type { Ctx } from '../src/bot.js';

function makeInitData(userId: number) {
  const p = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, username: 'tester' }),
  });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123456:TEST_TOKEN').digest();
  p.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return p.toString();
}

const mockBot = {
  botInfo: { username: 'Zemen_labs_bot' },
  isRunning: () => false,
  isInited: () => true,
  handleUpdate: vi.fn(async () => {}),
  api: {
    sendPhoto: vi.fn(async () => ({})),
    sendMessage: vi.fn(async () => ({})),
  },
} as unknown as Bot<Ctx>;

describe('Terms & Agreement + signup enforcement', () => {
  beforeEach(() => {
    insertedValues.length = 0;
  });

  it('includes comprehensive partner data sharing, event sponsor subscriber visibility, and third-party terms clauses without technical internals', () => {
    const fullText = JSON.stringify(TERMS_DOCUMENT).toLowerCase();
    expect(TERMS_DOCUMENT.sections.length).toBeGreaterThanOrEqual(16);
    expect(fullText).toContain('partners');
    expect(fullText).toContain('sponsors');
    expect(fullText).toContain('subscribers');
    expect(fullText).toContain('terms');
    expect(fullText.length).toBeGreaterThan(8000);
    for (const leak of ['/api/', 'postgresql', 'tgwebappdata', 'membertoken', 'samesite', 'content-security-policy', 'hmac', 'httponly', 'csrf']) {
      expect(fullText).not.toContain(leak);
    }
  });

  it('serves /api/terms, /terms, /signup, and /static/terms.js cleanly', async () => {
    const app = await createServer(mockBot);
    const apiRes = await app.inject({ url: '/api/terms' });
    expect(apiRes.statusCode).toBe(200);
    expect(apiRes.json().version).toBe(TERMS_VERSION);

    const htmlRes = await app.inject({ url: '/terms' });
    expect(htmlRes.statusCode).toBe(200);
    expect(htmlRes.headers['content-type']).toContain('text/html');

    const signupRes = await app.inject({ url: '/signup' });
    expect(signupRes.statusCode).toBe(200);
    expect(signupRes.body).toContain('href="/terms"');
    expect(signupRes.body).toContain('terms and agreement');
    expect(signupRes.body).toContain('of Zemen Labs');
    expect(signupRes.body).not.toContain('id="termsBox"');
    expect(signupRes.body).toContain('disabled>Join the club');

    const jsRes = await app.inject({ url: '/static/terms.js' });
    expect(jsRes.statusCode).toBe(200);
    expect(jsRes.body).toContain('...sections.map');
  });

  it('blocks signup unless showName, allowDm, and acceptTerms are all true', async () => {
    const app = await createServer(mockBot);
    const initData = makeInitData(777001);

    const missing = await app.inject({
      method: 'POST',
      url: '/api/signup',
      remoteAddress: '10.0.0.1',
      payload: { initData, fullName: 'Test Student', batchYear: 2017, gender: 'male' },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toMatch(/Terms/i);
    expect(insertedValues).toHaveLength(0);

    const partial = await app.inject({
      method: 'POST',
      url: '/api/signup',
      remoteAddress: '10.0.0.2',
      payload: {
        initData,
        fullName: 'Test Student',
        batchYear: 2017,
        gender: 'male',
        showName: true,
        allowDm: false,
        acceptTerms: true,
      },
    });
    expect(partial.statusCode).toBe(400);
    expect(insertedValues).toHaveLength(0);

    const noShow = await app.inject({
      method: 'POST',
      url: '/api/signup',
      remoteAddress: '10.0.0.4',
      payload: {
        initData,
        fullName: 'Test Student',
        batchYear: 2017,
        gender: 'male',
        showName: false,
        allowDm: true,
        acceptTerms: true,
      },
    });
    expect(noShow.statusCode).toBe(400);
    expect(insertedValues).toHaveLength(0);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/signup',
      remoteAddress: '10.0.0.3',
      payload: {
        initData: makeInitData(777002),
        fullName: 'Test Student',
        batchYear: 2017,
        gender: 'male',
        showName: true,
        allowDm: true,
        acceptTerms: true,
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().ok).toBe(true);
    expect(insertedValues).toHaveLength(1);
    expect(insertedValues[0]).toMatchObject({
      fullName: 'Test Student',
      privacyShowName: true,
      privacyAllowDm: true,
      termsVersion: TERMS_VERSION,
    });
  });
});
