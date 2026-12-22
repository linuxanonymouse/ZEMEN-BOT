import { createHmac } from 'node:crypto';
import { getTableName } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  event: null as null | { id: number; name: string; status: 'open' | 'live' | 'ended'; meetNote: string; createdBy: number; createdAt: Date; startedAt: Date | null },
  players: [] as Array<{
    id: number;
    eventId: number;
    studentId: number;
    trackId: number;
    targetId: number | null;
    stage: number;
    puzzles: { stage: number; title: string; prompt: string; answer: string }[];
    met: { targetId: number; at: string }[];
    awaitingUntil: Date | null;
    lastTryAt: Date | null;
    finishedAt: Date | null;
    joinedAt: Date;
  }>,
  students: [] as Array<{
    id: number;
    telegramId: number;
    username: string | null;
    fullName: string;
    batchYear: number;
    gender: 'male' | 'female';
    status: 'active' | 'pending' | 'banned';
    xp: number;
    badge: string;
    streak: number;
    lastActiveDate: string | null;
    privacyShowName: boolean;
    privacyAllowDm: boolean;
    activeLanguageId: number | null;
    inviteId: number | null;
    memberToken: string | null;
    termsAcceptedAt: Date | null;
    termsVersion: string | null;
    verifiedAt: Date | null;
    createdAt: Date;
  }>,
  nextScanToken: null as string | null,
};

function makeStudent(id: number, name: string, token: string, gender: 'male' | 'female' = 'male') {
  return {
    id,
    telegramId: 10_000 + id,
    username: `u${id}`,
    fullName: name,
    batchYear: 2018,
    gender,
    status: 'active' as const,
    xp: 600,
    badge: 'Silver',
    streak: 1,
    lastActiveDate: null,
    privacyShowName: true,
    privacyAllowDm: true,
    activeLanguageId: 1,
    inviteId: null,
    memberToken: token,
    termsAcceptedAt: new Date(),
    termsVersion: '2026-12-22-v1',
    verifiedAt: null,
    createdAt: new Date(),
  };
}

vi.mock('../src/config.js', () => ({
  config: {
    BOT_TOKEN: '123456:TEST_TOKEN',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'pw',
    SESSION_SECRET: 'sec',
    PUBLIC_URL: 'https://arena.example.com',
    ADMIN_IDS: [999],
  },
  isOwner: (id: number) => id === 999,
}));

vi.mock('../src/db/client.js', () => {
  const resolveTable = (tbl: unknown) => {
    try {
      return getTableName(tbl as never);
    } catch {
      return '';
    }
  };
  const makeQuery = (inTx = false) => ({
    from: (tbl: unknown) => {
      const name = resolveTable(tbl);
      const exec = async () => {
        if (name === 'events') return state.event ? [state.event] : [];
        if (name === 'event_players') return state.players;
        if (name === 'students') {
          if (state.nextScanToken !== null) {
            const tok = state.nextScanToken;
            state.nextScanToken = null;
            const hit = state.students.find((s) => s.memberToken === tok && s.id !== 1);
            return hit ? [hit] : [];
          }
          if (inTx) {
            return state.students[0] ? [state.students[0]] : [];
          }
          // Return target student (id 2) for targetClues lookup, else hunter (id 1)
          const target = state.students.find((s) => s.id === 2);
          return target ? [target] : state.students;
        }
        if (name === 'languages') return [{ id: 1, trackId: 1, name: 'JavaScript', track: 'Full Stack', lang: 'JavaScript' }];
        return [{ id: 1, name: 'Full Stack', track: 'Full Stack', lang: 'JavaScript' }];
      };
      const chain: Record<string, unknown> = {
        innerJoin: () => chain,
        leftJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => exec(),
        then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) => exec().then(resolve, reject),
      };
      return chain;
    },
  });
  return {
    db: {
      select: () => makeQuery(false),
      execute: async () => [],
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [],
          }),
        }),
      }),
      transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          execute: async () => [],
          select: () => makeQuery(true),
          insert: () => ({ values: async () => [] }),
          update: () => ({
            set: (vals: Record<string, unknown>) => {
              if ('memberToken' in vals && typeof vals.memberToken === 'string') {
                state.students[1]!.memberToken = vals.memberToken;
                if (typeof vals.xp === 'number') state.students[1]!.xp = vals.xp;
                if (typeof vals.badge === 'string') state.students[1]!.badge = vals.badge;
              } else if ('xp' in vals && typeof vals.xp === 'number') {
                state.students[0]!.xp = vals.xp;
                if (typeof vals.badge === 'string') state.students[0]!.badge = vals.badge;
              }
              return {
                where: () => ({
                  returning: async () => {
                    if ('met' in vals && Array.isArray(vals.met)) {
                      state.players[0]!.met = vals.met as { targetId: number; at: string }[];
                      return [state.players[0]];
                    }
                    return [];
                  },
                }),
              };
            },
          }),
        }),
    },
  };
});

import Fastify from 'fastify';
import { registerApi } from '../src/api.js';
import { eventBrief, eventView, foundText, isTargetVerified, join, verifyTargetScan } from '../src/services/events.js';

function tmaFor(tgId: number) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: tgId, username: 'u' }) });
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update('123456:TEST_TOKEN').digest();
  p.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return 'tma ' + p.toString();
}

describe('Blind Event Hunt, Coming Soon Gate & Rotating QR Verification', () => {
  beforeEach(() => {
    state.event = null;
    state.players = [];
    state.nextScanToken = null;
    state.students = [
      makeStudent(1, 'Abebe Hunter', 'token_hunter_1111111111'),
      makeStudent(2, 'Kaleab Target', 'token_target_2222222222'),
      makeStudent(3, 'Other Member', 'token_other_33333333333'),
    ];
  });

  it('shows Coming Soon when no event is live and blocks joining until admin starts it', async () => {
    const me = state.students[0]!;
    const v1 = await eventView(me as never);
    expect(v1?.state).toBe('coming_soon');
    const b1 = await eventBrief(me as never);
    expect(b1.comingSoon).toBe(true);

    const openEvent = { id: 1, name: 'Friday Hunt', status: 'open' as const, meetNote: '', createdBy: 999, createdAt: new Date(), startedAt: null };
    state.event = openEvent;
    expect((await eventView(me as never))?.state).toBe('coming_soon');
    expect((await join(me as never, openEvent)).kind).toBe('not_started');
  });

  it('hides target name after solving puzzles (hunt state with clues only), rotates target QR upon valid scan, and blocks replay', async () => {
    state.event = { id: 1, name: 'Friday Hunt', status: 'live', meetNote: 'Main Hall', createdBy: 999, createdAt: new Date(), startedAt: new Date() };
    state.players = [
      {
        id: 10,
        eventId: 1,
        studentId: 1,
        trackId: 1,
        targetId: 2,
        stage: 3,
        puzzles: [],
        met: [],
        awaitingUntil: null,
        lastTryAt: null,
        finishedAt: new Date(),
        joinedAt: new Date(),
      },
    ];

    const me = state.students[0]!;
    expect(isTargetVerified(state.players[0]!)).toBe(false);

    // 1. After solving puzzles, view MUST be `hunt` with clues and MUST NOT expose Kaleab's name
    const viewBefore = await eventView(me as never);
    expect(viewBefore?.state).toBe('hunt');
    expect(viewBefore?.reveal).toBeUndefined();
    expect(JSON.stringify(viewBefore)).not.toContain('Kaleab');
    expect(viewBefore?.clues).toMatchObject({ batchYear: 2018, badge: 'Silver' });
    expect(foundText(state.event)).toContain('QR Pass');

    // 2. Rejects numeric Telegram IDs (must scan QR token)
    const numTry = await verifyTargetScan(me as never, String(state.students[1]!.telegramId));
    expect(numTry.kind).toBe('invalid_qr');

    // 3. Rejects wrong person's QR code cleanly without leaking who they scanned
    state.nextScanToken = 'token_other_33333333333';
    const wrongPerson = await verifyTargetScan(me as never, 'https://arena.example.com/scanner?token=token_other_33333333333');
    expect(wrongPerson.kind).toBe('wrong_person');

    // 4. Validating Kaleab's QR token succeeds, rotates Kaleab's memberToken, and awards networking XP to both players
    const oldToken = state.students[1]!.memberToken!;
    state.nextScanToken = oldToken;
    const ok = await verifyTargetScan(me as never, `https://arena.example.com/scanner?token=${oldToken}`);
    expect(ok).toMatchObject({
      kind: 'verified',
      target: { name: 'Kaleab Target', batchYear: 2018 },
      rounds: 1,
      xpGain: 50,
      targetXpGain: 50,
    });
    expect(state.students[1]!.memberToken).not.toBe(oldToken);
    expect(state.students[0]!.xp).toBe(650);
    expect(state.students[1]!.xp).toBe(650);
    expect(state.players[0]!.met).toHaveLength(1);

    // 5. Replaying the same scan is rejected (already_verified)
    const replay = await verifyTargetScan(me as never, oldToken);
    expect(replay.kind).toBe('already_verified');
  });

  it('serves Coming Soon cleanly via /api/v1/event before admin starts event', async () => {
    const app = Fastify();
    await registerApi(app, () => {});
    const res = await app.inject({
      url: '/api/v1/event',
      headers: { authorization: tmaFor(state.students[0]!.telegramId) },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().view.state).toBe('coming_soon');
  });
});
