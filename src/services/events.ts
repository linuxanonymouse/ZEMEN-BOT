import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { badgesLog, eventGames, eventPlayers, events, languages, students, tracks, type EventPuzzle, type Student } from '../db/schema.js';
import { visiblePeers } from '../db/visibility.js';
import { badgeRank, effectiveBadge } from './badges.js';
import { isCorrect, pickTarget, promptBlocks, puzzlesFor, rng, STAGES, type GameDraft, type PromptBlock } from './eventPuzzles.js';
import { newMemberToken, parseScanInput } from './memberQr.js';

export const ANSWER_WINDOW_MS = 30 * 60_000;
export const TRY_COOLDOWN_MS = 2000;
export const NETWORKING_XP = 50;

export type EventRow = typeof events.$inferSelect;
export type PlayerRow = typeof eventPlayers.$inferSelect;

export type TargetClues = {
  batchYear: number;
  track: string;
  language: string | null;
  badge: string;
};

/**
 * Returns the active non-ended event (`open` = Coming Soon, or `live` = Started by admin),
 * or null if no event is scheduled yet (also shown as Coming Soon).
 */
export async function currentEvent(): Promise<EventRow | null> {
  const [e] = await db.select().from(events).where(ne(events.status, 'ended')).orderBy(desc(events.id)).limit(1);
  return e ?? null;
}

/** Creates a new event (defaults to `open` / Coming Soon until an admin starts it). */
export async function createEvent(
  name: string,
  by: number,
  opts: { status?: 'open' | 'live'; meetNote?: string } = {},
): Promise<{ event: EventRow } | { error: string }> {
  const clean = name.trim().slice(0, 80);
  if (clean.length < 3) return { error: 'Event name must be at least 3 characters.' };
  const status = opts.status ?? 'open';
  const event = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(424242)`);
    await tx.update(events).set({ status: 'ended' }).where(ne(events.status, 'ended'));
    const [c] = await tx
      .insert(events)
      .values({
        name: clean,
        createdBy: by,
        status,
        meetNote: opts.meetNote?.trim().slice(0, 300) ?? '',
        startedAt: status === 'live' ? new Date() : null,
      })
      .returning();
    return c!;
  });
  return { event };
}

export async function setEventName(name: string): Promise<EventRow | null> {
  const clean = name.trim().slice(0, 80);
  if (clean.length < 3) return null;
  const e = await currentEvent();
  if (!e) {
    const { event } = (await createEvent(clean, 0, { status: 'open' })) as { event: EventRow };
    return event;
  }
  const [u] = await db.update(events).set({ name: clean }).where(eq(events.id, e.id)).returning();
  return u ?? null;
}

/** Puzzles for a player: a random admin-made game for their track (or for all tracks), else the built-in ones. */
export async function makePuzzles(trackId: number, trackName: string, seed: number): Promise<EventPuzzle[]> {
  const pool = await db
    .select({ puzzles: eventGames.puzzles })
    .from(eventGames)
    .where(and(eq(eventGames.active, true), sql`(${eventGames.trackId} is null or ${eventGames.trackId} = ${trackId})`))
    .orderBy(eventGames.id);
  if (!pool.length) return puzzlesFor(trackName, seed);
  return pool[Math.floor(rng(seed)() * pool.length)]!.puzzles;
}

export async function createGame(by: number, d: GameDraft): Promise<{ id: number; track: string } | { error: string }> {
  let trackId: number | null = null;
  let trackName = 'all tracks';
  if (d.track !== 'all') {
    const all = await db.select().from(tracks);
    const key = d.track.replace(/[\s_-]/g, '');
    const t = all.find((x) => x.name.toLowerCase().replace(/[\s_-]/g, '').includes(key));
    if (!t) return { error: `Unknown track "${d.track}". Use: ${all.map((x) => x.name.toLowerCase().replace(/\s+/g, '')).join(', ')} or all.` };
    trackId = t.id;
    trackName = t.name;
  }
  const [g] = await db.insert(eventGames).values({ title: d.title, trackId, puzzles: d.puzzles, createdBy: by }).returning({ id: eventGames.id });
  return { id: g!.id, track: trackName };
}

export async function listGames() {
  return db
    .select({
      id: eventGames.id,
      title: eventGames.title,
      active: eventGames.active,
      stages: sql<number>`jsonb_array_length(${eventGames.puzzles})::int`,
      track: tracks.name,
    })
    .from(eventGames)
    .leftJoin(tracks, eq(tracks.id, eventGames.trackId))
    .orderBy(desc(eventGames.id))
    .limit(30);
}

export async function setGameActive(id: number, active: boolean) {
  const r = await db.update(eventGames).set({ active }).where(eq(eventGames.id, id)).returning({ title: eventGames.title });
  return r[0]?.title ?? null;
}

export async function setMeetNote(note: string): Promise<EventRow | null> {
  const clean = note.trim().slice(0, 300);
  const e = await currentEvent();
  if (!e) {
    const { event } = (await createEvent('Arena Hunt', 0, { status: 'open', meetNote: clean })) as { event: EventRow };
    return event;
  }
  const [u] = await db.update(events).set({ meetNote: clean }).where(eq(events.id, e.id)).returning();
  return u ?? null;
}

export async function trackOf(s: Student): Promise<{ id: number; name: string } | null> {
  if (!s.activeLanguageId) return null;
  const [t] = await db
    .select({ id: tracks.id, name: tracks.name })
    .from(languages)
    .innerJoin(tracks, eq(tracks.id, languages.trackId))
    .where(eq(languages.id, s.activeLanguageId));
  return t ?? null;
}

export async function getPlayer(eventId: number, studentId: number): Promise<PlayerRow | null> {
  const [p] = await db.select().from(eventPlayers).where(and(eq(eventPlayers.eventId, eventId), eq(eventPlayers.studentId, studentId)));
  if (!p) return null;
  if (p.puzzles.length) return p;
  const [t] = await db.select({ name: tracks.name }).from(tracks).where(eq(tracks.id, p.trackId));
  const [u] = await db
    .update(eventPlayers)
    .set({ puzzles: await makePuzzles(p.trackId, t?.name ?? '', eventId * 1_000_003 + studentId) })
    .where(eq(eventPlayers.id, p.id))
    .returning();
  return u ?? p;
}

export type JoinResult =
  | { kind: 'closed' | 'not_started' | 'no_context' | 'inactive' | 'already' }
  | {
      kind: 'joined';
      player: PlayerRow;
      /** Players who were waiting for a same-gender partner and now hunt for the newcomer. */
      matched: { student: Student; player: PlayerRow }[];
    };

/**
 * Joins a LIVE event. Rejects if the event is still in Coming Soon (`open`) or `ended`.
 * THE GENDER RULE: the hidden person is always picked among players of the SAME gender (visiblePeers).
 */
export async function join(me: Student, event: EventRow): Promise<JoinResult> {
  if (me.status !== 'active') return { kind: 'inactive' };
  if (event.status === 'ended') return { kind: 'closed' };
  if (event.status !== 'live') return { kind: 'not_started' };
  const track = await trackOf(me);
  if (!track) return { kind: 'no_context' };

  return db.transaction(async (tx): Promise<JoinResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(${event.id})`);
    const [fresh] = await tx.select().from(events).where(eq(events.id, event.id));
    if (!fresh || fresh.status === 'ended') return { kind: 'closed' };
    if (fresh.status !== 'live') return { kind: 'not_started' };

    const [mine] = await tx
      .select({ id: eventPlayers.id })
      .from(eventPlayers)
      .where(and(eq(eventPlayers.eventId, event.id), eq(eventPlayers.studentId, me.id)));
    if (mine) return { kind: 'already' };

    const others = await tx
      .select({ p: eventPlayers, student: students })
      .from(eventPlayers)
      .innerJoin(students, eq(students.id, eventPlayers.studentId))
      .where(and(eq(eventPlayers.eventId, event.id), visiblePeers(me)));
    const lookedFor = new Map<number, number>();
    for (const o of others) if (o.p.targetId) lookedFor.set(o.p.targetId, (lookedFor.get(o.p.targetId) ?? 0) + 1);
    const target = pickTarget(others.map((o) => ({ studentId: o.p.studentId, lookedForBy: lookedFor.get(o.p.studentId) ?? 0 })));

    const [player] = await tx
      .insert(eventPlayers)
      .values({
        eventId: event.id,
        studentId: me.id,
        trackId: track.id,
        targetId: target?.studentId ?? null,
        puzzles: await makePuzzles(track.id, track.name, event.id * 1_000_003 + me.id + Math.floor(Math.random() * 1_000_000)),
        awaitingUntil: new Date(Date.now() + ANSWER_WINDOW_MS),
      })
      .returning();

    const matched: { student: Student; player: PlayerRow }[] = [];
    for (const o of others.filter((x) => !x.p.targetId)) {
      const [u] = await tx.update(eventPlayers).set({ targetId: me.id }).where(eq(eventPlayers.id, o.p.id)).returning();
      if (u) matched.push({ student: o.student, player: u });
    }
    return { kind: 'joined', player: player!, matched };
  });
}

/** Admin action: launches the current `open` event to `live`, or creates & launches one if none exists. */
export async function startEvent(event?: EventRow | null, by = 0): Promise<{ ok: true; event: EventRow } | { error: string }> {
  const e = event ?? (await currentEvent());
  if (!e) {
    const r = await createEvent('Arena Hunt', by, { status: 'live' });
    if ('error' in r) return r;
    return { ok: true, event: r.event };
  }
  if (e.status === 'live') return { error: 'This event is already live.' };
  if (e.status === 'ended') {
    const r = await createEvent(e.name, by, { status: 'live', meetNote: e.meetNote });
    if ('error' in r) return r;
    return { ok: true, event: r.event };
  }
  const [u] = await db
    .update(events)
    .set({ status: 'live', startedAt: e.startedAt ?? new Date() })
    .where(eq(events.id, e.id))
    .returning();
  return { ok: true, event: u! };
}

/** Admin action: puts a live event back into Coming Soon (`open`) state. */
export async function pauseEvent(): Promise<EventRow | null> {
  const e = await currentEvent();
  if (!e) return null;
  const [u] = await db.update(events).set({ status: 'open' }).where(eq(events.id, e.id)).returning();
  return u ?? null;
}

/** Tell players who finished while nobody was there to find that their hidden person has arrived (CLUES ONLY, NO NAME). */
export async function revealsForMatched(matched: { student: Student; player: PlayerRow }[]) {
  const out: { telegramId: number; clues: TargetClues }[] = [];
  for (const m of matched) {
    if (!m.player.finishedAt) continue;
    const clues = await targetClues(m.student, m.player);
    if (clues) out.push({ telegramId: m.student.telegramId, clues });
  }
  return out;
}

export async function endEvent(): Promise<EventRow | null> {
  const e = await currentEvent();
  if (!e) return null;
  const [u] = await db.update(events).set({ status: 'ended' }).where(eq(events.id, e.id)).returning();
  return u ?? null;
}

/** Aggregate counts only (no names): safe for admins. */
export async function eventStats(event: EventRow) {
  const rows = await db
    .select({
      gender: students.gender,
      joined: sql<number>`count(*)::int`,
      paired: sql<number>`count(${eventPlayers.targetId})::int`,
      finished: sql<number>`count(${eventPlayers.finishedAt})::int`,
      verified: sql<number>`coalesce(sum(jsonb_array_length(${eventPlayers.met})), 0)::int`,
      waiting: sql<number>`count(*) filter (where ${eventPlayers.targetId} is null)::int`,
    })
    .from(eventPlayers)
    .innerJoin(students, eq(students.id, eventPlayers.studentId))
    .where(eq(eventPlayers.eventId, event.id))
    .groupBy(students.gender);
  return rows;
}

export function puzzleText(event: EventRow, p: PlayerRow): string {
  const z = p.puzzles[p.stage] ?? p.puzzles[0];
  if (!z) return `<b>${esc(event.name)}</b>\nNo puzzle stages found. Tap /event to refresh.`;
  return (
    `<b>${esc(event.name)}</b>\nStage ${p.stage + 1} of ${p.puzzles.length} · ${esc(z.title)}\n\n${z.prompt}\n\n` +
    `Send your answer as a message. You can try as many times as you like.`
  );
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Marks that the player's next plain message is an answer (stored in the database, so it works on serverless hosting). */
export async function openAnswerWindow(playerId: number) {
  await db.update(eventPlayers).set({ awaitingUntil: new Date(Date.now() + ANSWER_WINDOW_MS) }).where(eq(eventPlayers.id, playerId));
}

export const isTargetVerified = (p: Pick<PlayerRow, 'targetId' | 'met'>) =>
  !!p.targetId && p.met.some((m) => m.targetId === p.targetId);

/** Anonymous clues for the hidden person (NEVER includes name or username). Enforces same-gender rule. */
export async function targetClues(me: Student, p: PlayerRow): Promise<TargetClues | null> {
  if (!p.targetId) return null;
  const [row] = await db
    .select({
      batchYear: students.batchYear,
      badge: students.badge,
      activeLanguageId: students.activeLanguageId,
    })
    .from(students)
    .where(and(eq(students.id, p.targetId), visiblePeers(me)));
  if (!row) return null;

  let trackName = 'Club Member';
  let langName: string | null = null;
  if (row.activeLanguageId) {
    const [tl] = await db
      .select({ track: tracks.name, lang: languages.name })
      .from(languages)
      .innerJoin(tracks, eq(tracks.id, languages.trackId))
      .where(eq(languages.id, row.activeLanguageId));
    if (tl) {
      trackName = tl.track;
      langName = tl.lang;
    }
  } else {
    const [tp] = await db
      .select({ track: tracks.name })
      .from(eventPlayers)
      .innerJoin(tracks, eq(tracks.id, eventPlayers.trackId))
      .where(and(eq(eventPlayers.eventId, p.eventId), eq(eventPlayers.studentId, p.targetId)));
    if (tp) trackName = tp.track;
  }

  return { batchYear: row.batchYear, track: trackName, language: langName, badge: row.badge };
}

/** The hidden person's identity. ONLY revealed after QR scan verification (checked against visiblePeers). */
export async function revealTarget(me: Student, p: PlayerRow): Promise<{ name: string; batchYear: number; telegramId: number } | null> {
  if (!p.targetId) return null;
  const [t] = await db
    .select({ name: students.fullName, batchYear: students.batchYear, telegramId: students.telegramId })
    .from(students)
    .where(and(eq(students.id, p.targetId), visiblePeers(me)));
  return t ?? null;
}

export type SubmitResult =
  | { kind: 'none' }
  | { kind: 'slow' }
  | { kind: 'wrong' }
  | { kind: 'next'; player: PlayerRow }
  | { kind: 'done'; player: PlayerRow };

/** `open: true` = the Mini App is on screen, so no separate "open the puzzle" step is needed. */
export async function submitAnswer(me: Student, text: string, opts: { open?: boolean } = {}): Promise<SubmitResult> {
  const event = await currentEvent();
  if (!event || event.status !== 'live') return { kind: 'none' };
  const p = await getPlayer(event.id, me.id);
  const now = Date.now();
  if (!p || p.finishedAt) return { kind: 'none' };
  if (!opts.open && (!p.awaitingUntil || p.awaitingUntil.getTime() < now)) return { kind: 'none' };
  if (p.lastTryAt && now - p.lastTryAt.getTime() < TRY_COOLDOWN_MS) return { kind: 'slow' };

  await db.update(eventPlayers).set({ lastTryAt: new Date(now) }).where(eq(eventPlayers.id, p.id));
  const z = p.puzzles[p.stage];
  if (!z || !isCorrect(text, z.answer)) return { kind: 'wrong' };

  const stage = p.stage + 1;
  const done = stage >= p.puzzles.length;
  // IMPORTANT: Do NOT add targetId to `met` here! `met` is only recorded once the player finds & scans their QR code.
  const [u] = await db
    .update(eventPlayers)
    .set(done ? { stage, finishedAt: new Date(), awaitingUntil: null } : { stage, awaitingUntil: new Date(now + ANSWER_WINDOW_MS) })
    .where(and(eq(eventPlayers.id, p.id), eq(eventPlayers.stage, p.stage)))
    .returning();
  if (!u) return { kind: 'wrong' };
  return done ? { kind: 'done', player: u } : { kind: 'next', player: u };
}

export type ScanTargetResult =
  | { kind: 'no_event' | 'not_ready' | 'invalid_qr' | 'already_verified' | 'wrong_person' }
  | {
      kind: 'verified';
      target: { name: string; batchYear: number; telegramId: number };
      rounds: number;
      xpGain: number;
      targetXpGain: number;
    };

/**
 * Validates a scanned personal Club QR Pass against the player's assigned hidden target.
 * - Accepts ONLY cryptographic `memberToken` QR payloads (never numeric Telegram IDs).
 * - Rotates the claimed target's QR token immediately so they can keep networking.
 * - Awards `NETWORKING_XP` points to BOTH the hunter and the found person.
 * - Never reveals who an incorrect QR belongs to (`wrong_person`).
 */
export async function verifyTargetScan(me: Student, rawCode: string): Promise<ScanTargetResult> {
  const event = await currentEvent();
  if (!event || event.status !== 'live') return { kind: 'no_event' };

  const parsed = parseScanInput(rawCode);
  if (!parsed || parsed.kind !== 'token') return { kind: 'invalid_qr' };

  return db.transaction(async (tx): Promise<ScanTargetResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(${event.id})`);
    const [p] = await tx
      .select()
      .from(eventPlayers)
      .where(and(eq(eventPlayers.eventId, event.id), eq(eventPlayers.studentId, me.id)));

    if (!p || !p.finishedAt || !p.targetId) return { kind: 'not_ready' };
    if (isTargetVerified(p)) return { kind: 'already_verified' };

    const [scanned] = await tx
      .select()
      .from(students)
      .where(and(eq(students.memberToken, parsed.token), visiblePeers(me)))
      .limit(1);

    if (!scanned || scanned.id !== p.targetId) {
      return { kind: 'wrong_person' };
    }

    // Rotate target's QR token immediately AND award networking XP to both target and hunter.
    const nextToken = newMemberToken();
    const targetNewXp = scanned.xp + NETWORKING_XP;
    const targetNewBadge = effectiveBadge(targetNewXp, !!scanned.verifiedAt);
    await tx
      .update(students)
      .set({ memberToken: nextToken, xp: targetNewXp, badge: targetNewBadge })
      .where(eq(students.id, scanned.id));
    if (badgeRank(targetNewBadge) > badgeRank(scanned.badge)) {
      await tx.insert(badgesLog).values({ studentId: scanned.id, badge: targetNewBadge });
    }

    const [freshMe] = await tx.select().from(students).where(eq(students.id, me.id));
    const curMe = freshMe ?? me;
    const hunterNewXp = curMe.xp + NETWORKING_XP;
    const hunterNewBadge = effectiveBadge(hunterNewXp, !!curMe.verifiedAt);
    await tx
      .update(students)
      .set({ xp: hunterNewXp, badge: hunterNewBadge })
      .where(eq(students.id, curMe.id));
    if (badgeRank(hunterNewBadge) > badgeRank(curMe.badge)) {
      await tx.insert(badgesLog).values({ studentId: curMe.id, badge: hunterNewBadge });
    }

    const met = [...p.met, { targetId: scanned.id, at: new Date().toISOString() }];
    const [updated] = await tx.update(eventPlayers).set({ met }).where(eq(eventPlayers.id, p.id)).returning();

    return {
      kind: 'verified',
      target: { name: scanned.fullName, batchYear: scanned.batchYear, telegramId: scanned.telegramId },
      rounds: (updated ?? p).met.length,
      xpGain: NETWORKING_XP,
      targetXpGain: NETWORKING_XP,
    };
  });
}

export type NextRound = { kind: 'started'; player: PlayerRow } | { kind: 'not_finished' | 'not_verified' | 'no_event' | 'nobody_left' };

/**
 * Another round: a NEW hidden person of the same gender (never someone already found & scanned) and a fresh puzzle set.
 * Only possible once the current round's target has been found and verified by QR scan.
 */
export async function nextRound(me: Student): Promise<NextRound> {
  const event = await currentEvent();
  if (!event || event.status !== 'live') return { kind: 'no_event' };
  const track = await trackOf(me);
  if (!track) return { kind: 'no_event' };
  return db.transaction(async (tx): Promise<NextRound> => {
    await tx.execute(sql`select pg_advisory_xact_lock(${event.id})`);
    const [p] = await tx.select().from(eventPlayers).where(and(eq(eventPlayers.eventId, event.id), eq(eventPlayers.studentId, me.id)));
    if (!p || !p.finishedAt || !p.targetId) return { kind: 'not_finished' };
    if (!isTargetVerified(p)) return { kind: 'not_verified' };

    const pool = await tx
      .select({ studentId: eventPlayers.studentId })
      .from(eventPlayers)
      .innerJoin(students, eq(students.id, eventPlayers.studentId))
      .where(and(eq(eventPlayers.eventId, event.id), visiblePeers(me)));
    const metIds = new Set(p.met.map((m) => m.targetId));
    const all = await tx.select({ targetId: eventPlayers.targetId }).from(eventPlayers).where(eq(eventPlayers.eventId, event.id));
    const lookedFor = new Map<number, number>();
    for (const a of all) if (a.targetId) lookedFor.set(a.targetId, (lookedFor.get(a.targetId) ?? 0) + 1);
    const target = pickTarget(pool.filter((c) => !metIds.has(c.studentId)).map((c) => ({ studentId: c.studentId, lookedForBy: lookedFor.get(c.studentId) ?? 0 })));
    if (!target) return { kind: 'nobody_left' };

    const [u] = await tx
      .update(eventPlayers)
      .set({
        targetId: target.studentId,
        stage: 0,
        finishedAt: null,
        lastTryAt: null,
        puzzles: await makePuzzles(track.id, track.name, event.id * 1_000_003 + me.id + p.met.length * 7919 + Math.floor(Math.random() * 1_000_000)),
        awaitingUntil: new Date(Date.now() + ANSWER_WINDOW_MS),
      })
      .where(eq(eventPlayers.id, p.id))
      .returning();
    return { kind: 'started', player: u! };
  });
}

/** Everyone this student has found AND QR-verified in any event, newest first. Same-gender only. */
export async function meetups(me: Student) {
  const rows = await db
    .select({ met: eventPlayers.met, eventName: events.name })
    .from(eventPlayers)
    .innerJoin(events, eq(events.id, eventPlayers.eventId))
    .where(eq(eventPlayers.studentId, me.id));
  const flat = rows.flatMap((r) => r.met.map((m) => ({ ...m, eventName: r.eventName })));
  if (!flat.length) return [];
  const peers = await db
    .select({ id: students.id, name: students.fullName, batchYear: students.batchYear })
    .from(students)
    .where(and(inArray(students.id, [...new Set(flat.map((m) => m.targetId))]), visiblePeers(me)));
  const byId = new Map(peers.map((p) => [p.id, p]));
  return flat
    .filter((m) => byId.has(m.targetId))
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((m) => ({ id: m.targetId, name: byId.get(m.targetId)!.name, batchYear: byId.get(m.targetId)!.batchYear, at: m.at, eventName: m.eventName }));
}

export const foundText = (e: EventRow) =>
  `👀 Someone from the club solved their puzzle and is looking for you${e.meetNote ? ` (${e.meetNote})` : ''}! Keep your Club QR Pass ready (/myqr) for them to scan.`;

export type EventView = {
  event: { id: number; name: string; status: 'open' | 'live' | 'ended'; meetNote: string };
  total: number;
  state: 'coming_soon' | 'join' | 'no_partner' | 'play' | 'hunt' | 'done';
  stage?: number;
  title?: string;
  blocks?: PromptBlock[];
  clues?: TargetClues | null;
  reveal?: { name: string; batchYear: number } | null;
  round?: number;
  rounds?: number;
};

/** Everything the Mini App needs to draw the event screen. Never exposes puzzle answers or unverified target names. */
export async function eventView(me: Student, opts: { openWindow?: boolean } = {}): Promise<EventView | null> {
  const e = await currentEvent();
  if (!e || e.status !== 'live') {
    return {
      event: {
        id: e?.id ?? 0,
        name: e?.name ?? 'Club Event Hunt',
        status: e?.status ?? 'open',
        meetNote: e?.meetNote ?? '',
      },
      total: STAGES,
      state: 'coming_soon',
    };
  }
  const base = { event: { id: e.id, name: e.name, status: e.status, meetNote: e.meetNote }, total: STAGES };
  const p = await getPlayer(e.id, me.id);
  if (!p) return { ...base, state: 'join' };
  if (p.finishedAt) {
    if (!p.targetId) return { ...base, state: 'no_partner' };
    if (!isTargetVerified(p)) {
      return { ...base, state: 'hunt', round: p.met.length + 1, clues: await targetClues(me, p) };
    }
    const t = await revealTarget(me, p);
    return { ...base, state: 'done', rounds: p.met.length, reveal: t ? { name: t.name, batchYear: t.batchYear } : null };
  }
  if (opts.openWindow) await openAnswerWindow(p.id);
  const z = p.puzzles[p.stage];
  if (!z) {
    const [u] = await db
      .update(eventPlayers)
      .set({ finishedAt: new Date(), awaitingUntil: null })
      .where(eq(eventPlayers.id, p.id))
      .returning();
    const updated = u ?? p;
    if (!updated.targetId) return { ...base, state: 'no_partner' };
    if (!isTargetVerified(updated)) {
      return { ...base, state: 'hunt', round: updated.met.length + 1, clues: await targetClues(me, updated) };
    }
    const t = await revealTarget(me, updated);
    return { ...base, state: 'done', rounds: updated.met.length, reveal: t ? { name: t.name, batchYear: t.batchYear } : null };
  }
  return { ...base, total: p.puzzles.length, round: p.met.length + 1, state: 'play', stage: p.stage + 1, title: z.title, blocks: promptBlocks(z.prompt) };
}

/** Small summary for the home banner. */
export async function eventBrief(me: Student) {
  const e = await currentEvent();
  if (!e || e.status !== 'live') {
    return {
      name: e?.name ?? 'Club Event Hunt',
      status: (e?.status ?? 'open') as 'open' | 'live' | 'ended',
      comingSoon: true,
      joined: false,
      finished: false,
      verified: false,
    };
  }
  const p = await getPlayer(e.id, me.id);
  return {
    name: e.name,
    status: e.status,
    comingSoon: false,
    joined: !!p,
    finished: !!p?.finishedAt,
    verified: p ? isTargetVerified(p) : false,
  };
}
