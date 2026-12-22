import { and, count, desc, eq, ilike, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  badgesLog,
  eventPlayers,
  friendships,
  invites,
  studentLanguageProgress,
  students,
  submissions,
} from '../db/schema.js';

/**
 * How a member joined.
 *  - "qr":   they used a club QR code (the QR holds an invite link, so this covers that link too). students.invite_id is set.
 *  - "link": they opened the bot without an invite (plain bot link) and used open sign-up. students.invite_id is empty.
 */
export type JoinSource = 'qr' | 'link';
export const sourceOf = (inviteId: number | null): JoinSource => (inviteId == null ? 'link' : 'qr');

export type MemberFilter = {
  source?: JoinSource;
  batch?: number;
  status?: 'active' | 'pending' | 'banned';
  q?: string;
  limit?: number;
  offset?: number;
};

/** Escapes % and _ so a search like "100%" is a plain text search, not a wildcard. */
const likeSafe = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function where(f: MemberFilter): SQL | undefined {
  const parts: SQL[] = [];
  if (f.source === 'qr') parts.push(isNotNull(students.inviteId));
  if (f.source === 'link') parts.push(isNull(students.inviteId));
  if (f.batch) parts.push(eq(students.batchYear, f.batch));
  if (f.status) parts.push(eq(students.status, f.status));
  const q = f.q?.trim().replace(/^@/, '');
  if (q) {
    const pat = `%${likeSafe(q)}%`;
    parts.push(or(ilike(students.fullName, pat), ilike(students.username, pat))!);
  }
  return parts.length ? and(...parts) : undefined;
}

export async function members(f: MemberFilter) {
  const limit = Math.min(Math.max(f.limit ?? 30, 1), 100);
  const offset = Math.max(f.offset ?? 0, 0);
  const w = where(f);
  const [{ n }] = (await db.select({ n: count() }).from(students).where(w)) as [{ n: number }];
  const rows = await db
    .select({
      id: students.id,
      telegramId: students.telegramId,
      name: students.fullName,
      batchYear: students.batchYear,
      gender: students.gender,
      username: students.username,
      status: students.status,
      xp: students.xp,
      badge: students.badge,
      verifiedAt: students.verifiedAt,
      inviteId: students.inviteId,
      joinedAt: students.createdAt,
    })
    .from(students)
    .where(w)
    .orderBy(desc(students.createdAt), desc(students.id))
    .limit(limit)
    .offset(offset);
  return {
    total: n,
    rows: rows.map((r) => ({
      id: r.id,
      telegramId: r.telegramId,
      name: r.name,
      batchYear: r.batchYear,
      gender: r.gender,
      username: r.username,
      status: r.status,
      xp: r.xp,
      badge: r.badge,
      verified: !!r.verifiedAt,
      inviteId: r.inviteId,
      source: sourceOf(r.inviteId),
      joinedAt: r.joinedAt.toISOString(),
    })),
  };
}

export async function setMemberStatus(telegramId: number, status: 'active' | 'banned') {
  const [row] = await db
    .update(students)
    .set({ status })
    .where(eq(students.telegramId, telegramId))
    .returning({ id: students.id, telegramId: students.telegramId, name: students.fullName, status: students.status });
  return row ?? null;
}

/**
 * Permanently removes a member and all dependent records (progress, submissions, badges, friendships,
 * and event participations) so they can register again from scratch with /start.
 */
export async function removeMember(telegramId: number) {
  return db.transaction(async (tx) => {
    const [st] = await tx
      .select({ id: students.id, telegramId: students.telegramId, name: students.fullName, inviteId: students.inviteId })
      .from(students)
      .where(eq(students.telegramId, telegramId));
    if (!st) return null;

    await tx.delete(studentLanguageProgress).where(eq(studentLanguageProgress.studentId, st.id));
    await tx.delete(submissions).where(eq(submissions.studentId, st.id));
    await tx.delete(badgesLog).where(eq(badgesLog.studentId, st.id));
    await tx.delete(friendships).where(or(eq(friendships.requesterId, st.id), eq(friendships.addresseeId, st.id)));
    await tx.update(eventPlayers).set({ targetId: null }).where(eq(eventPlayers.targetId, st.id));
    await tx.delete(eventPlayers).where(eq(eventPlayers.studentId, st.id));
    if (st.inviteId != null) {
      await tx
        .update(invites)
        .set({ uses: sql`greatest(${invites.uses} - 1, 0)` })
        .where(eq(invites.id, st.inviteId));
    }
    await tx.delete(students).where(eq(students.id, st.id));

    return { id: st.id, telegramId: st.telegramId, name: st.name };
  });
}

export async function summary() {
  const [t] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) filter (where ${students.status} = 'active')::int`,
      pending: sql<number>`count(*) filter (where ${students.status} = 'pending')::int`,
      banned: sql<number>`count(*) filter (where ${students.status} = 'banned')::int`,
      verified: sql<number>`count(*) filter (where ${students.verifiedAt} is not null)::int`,
      qr: sql<number>`count(${students.inviteId})::int`,
      day: sql<number>`count(*) filter (where ${students.createdAt} > now() - interval '24 hours')::int`,
      week: sql<number>`count(*) filter (where ${students.createdAt} > now() - interval '7 days')::int`,
    })
    .from(students);
  const byBatch = await db
    .select({
      batchYear: students.batchYear,
      total: sql<number>`count(*)::int`,
      qr: sql<number>`count(${students.inviteId})::int`,
    })
    .from(students)
    .groupBy(students.batchYear)
    .orderBy(desc(students.batchYear));
  const qrCodes = await db
    .select({
      id: invites.id,
      createdAt: invites.createdAt,
      expiresAt: invites.expiresAt,
      revokedAt: invites.revokedAt,
      uses: invites.uses,
      maxUses: invites.maxUses,
    })
    .from(invites)
    .orderBy(desc(invites.createdAt))
    .limit(10);
  const now = Date.now();
  return {
    total: t?.total ?? 0,
    active: t?.active ?? 0,
    pending: t?.pending ?? 0,
    banned: t?.banned ?? 0,
    verified: t?.verified ?? 0,
    qr: t?.qr ?? 0,
    link: (t?.total ?? 0) - (t?.qr ?? 0),
    last24h: t?.day ?? 0,
    last7d: t?.week ?? 0,
    byBatch: byBatch.map((b) => ({ batchYear: b.batchYear, total: b.total, qr: b.qr, link: b.total - b.qr })),
    qrCodes: qrCodes.map((q) => ({
      id: q.id,
      createdAt: q.createdAt.toISOString(),
      uses: q.uses,
      maxUses: q.maxUses,
      state: q.revokedAt ? 'revoked' : q.expiresAt.getTime() < now ? 'expired' : q.uses >= q.maxUses ? 'full' : 'active',
    })),
  };
}

/** One CSV cell. Quotes when needed, and defuses spreadsheet formulas (=, +, -, @) even after whitespace. */
export function csvCell(v: string | number | null): string {
  let s = v == null ? '' : String(v);
  if (/^[\s]*[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function membersCsv(): Promise<{ csv: string; count: number }> {
  const { rows, total } = await members({ limit: 100, offset: 0 }).then(async (first) => {
    const all = [...first.rows];
    for (let off = 100; off < first.total; off += 100) all.push(...(await members({ limit: 100, offset: off })).rows);
    return { rows: all, total: first.total };
  });
  const head = ['name', 'batch', 'joined_via', 'gender', 'telegram_username', 'status', 'joined_at'];
  const lines = rows.map((r) => [r.name, r.batchYear, r.source === 'qr' ? 'QR code' : 'Bot link', r.gender, r.username ?? '', r.status, r.joinedAt].map(csvCell).join(','));
  return { csv: [head.join(','), ...lines].join('\n') + '\n', count: total };
}
