import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { eventGames, eventPlayers, events, languages, students, tracks, type EventPuzzle, type Student } from '../db/schema.js';
import { visiblePeers } from '../db/visibility.js';
import { isCorrect, pickTarget, promptBlocks, puzzlesFor, rng, STAGES, type GameDraft, type PromptBlock } from './eventPuzzles.js';

export const ANSWER_WINDOW_MS = 30 * 60_000;
export const TRY_COOLDOWN_MS = 2000;

export type EventRow = typeof events.$inferSelect;
export type PlayerRow = typeof eventPlayers.$inferSelect;

/**
 * THE event. It is always on: if no event is running, "Arena Hunt" is created on the spot, so students
 * never see "no event". (/endevent only starts a fresh round for everybody.)
 */
export async function currentEvent(): Promise<EventRow | null> {
  const find = async () => (await db.select().from(events).where(ne(events.status, 'ended')).orderBy(desc(events.id)).limit(1))[0] ?? null;
  const e = await find();
  if (e) return e;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(424242)`);
    const [again] = await tx.select().from(events).where(ne(events.status, 'ended')).orderBy(desc(events.id)).limit(1);
    if (again) return again;
    const [c] = await tx.insert(events).values({ name: 'Arena Hunt', createdBy: 0, status: 'live', startedAt: new Date() }).returning();
    return c!;
  });
}

export async function createEvent(_name: string, _by: number): Promise<{ event: EventRow } | { error: string }> {
  return { error: 'The event is always on. Rename it with /eventname, and add games with /newgame.' };
}

export async function setEventName(name: string): Promise<EventRow | null> {
  const e = await currentEvent();
  if (!e) return null;
  const [u] = await db.update(events).set({ name: name.trim().slice(0, 80) }).where(eq(events.id, e.id)).returning();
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
  const e = await currentEvent();
  if (!e) return null;
  const [u] = await db.update(events).set({ meetNote: note.trim().slice(0, 300) }).where(eq(events.id, e.id)).returning();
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
  // A player who joined under the old two-step flow has no puzzles yet: create them now.
  const [t] = await db.select({ name: tracks.name }).from(tracks).where(eq(tracks.id, p.trackId));
  const [u] = await db
    .update(eventPlayers)
    .set({ puzzles: await makePuzzles(p.trackId, t?.name ?? '', eventId * 1_000_003 + studentId) })
    .where(eq(eventPlayers.id, p.id))
    .returning();
  return u ?? p;
}

export type JoinResult =
  | { kind: 'closed' | 'no_context' | 'inactive' | 'already' }
  | {
      kind: 'joined';
      player: PlayerRow;
      /** Players who were waiting for a same-gender partner and now look for the newcomer. */
      matched: { student: Student; player: PlayerRow }[];
    };

/**
 * Joining starts the game at once, however many people are in. THE GENDER RULE: the hidden person is always
 * picked among players of the SAME gender (visiblePeers). The first player of a gender can play right away;
 * their person is the next same-gender player who joins. An advisory lock keeps simultaneous joins safe.
 */
export async function join(me: Student, event: EventRow): Promise<JoinResult> {
  if (me.status !== 'active') return { kind: 'inactive' };
  if (event.status === 'ended') return { kind: 'closed' };
  const track = await trackOf(me);
  if (!track) return { kind: 'no_context' };

  return db.transaction(async (tx): Promise<JoinResult> => {
    await tx.execute(sql`select pg_advisory_xact_lock(${event.id})`);
    // Events created by the older two-step flow are still "open": the first join makes them live.
    if (event.status === 'open') await tx.update(events).set({ status: 'live', startedAt: new Date() }).where(eq(events.id, event.id));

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
      const met = o.p.finishedAt ? [...o.p.met, { targetId: me.id, at: new Date().toISOString() }] : o.p.met; // already finished: this is their meet-up
      const [u] = await tx.update(eventPlayers).set({ targetId: me.id, met }).where(eq(eventPlayers.id, o.p.id)).returning();
      if (u) matched.push({ student: o.student, player: u });
    }
    return { kind: 'joined', player: player!, matched };
  });
}

/** Only for old two-step events that are still "open": makes them live. New events are live from the start. */
export async function startEvent(event: EventRow): Promise<{ ok: true } | { error: string }> {
  if (event.status !== 'open') return { error: 'This event is already live.' };
  await db.update(events).set({ status: 'live', startedAt: new Date() }).where(eq(events.id, event.id));
  return { ok: true };
}

/** Tell players who finished while nobody was there to find that their person has arrived. */
export async function revealsForMatched(matched: { student: Student; player: PlayerRow }[]) {
  const out: { telegramId: number; name: string; batchYear: number }[] = [];
  for (const m of matched) {
    if (!m.player.finishedAt) continue;
    const t = await revealTarget(m.student, m.player);
    if (t) out.push({ telegramId: m.student.telegramId, name: t.name, batchYear: t.batchYear });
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

/** The hidden person. Only returned when they are a visible peer, so the gender rule is checked again here. */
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
  const done = stage >= p.puzzles.length; // a game can have any number of stages
  const [u] = await db
    .update(eventPlayers)
    .set(
      done
        ? { stage, finishedAt: new Date(), awaitingUntil: null, met: p.targetId ? [...p.met, { targetId: p.targetId, at: new Date().toISOString() }] : p.met }
        : { stage, awaitingUntil: new Date(now + ANSWER_WINDOW_MS) },
    )
    .where(and(eq(eventPlayers.id, p.id), eq(eventPlayers.stage, p.stage))) // a double tap cannot skip a stage
    .returning();
  if (!u) return { kind: 'wrong' };
  return done ? { kind: 'done', player: u } : { kind: 'next', player: u };
}

export type NextRound = { kind: 'started'; player: PlayerRow } | { kind: 'not_finished' | 'no_event' | 'nobody_left' };

/**
 * Another round: a NEW hidden person of the same gender (never someone already found) and a fresh puzzle set.
 * Only possible once the current round is finished and its person was revealed.
 */
export async function nextRound(me: Student): Promise<NextRound> {
  const event = await currentEvent();
  if (!event || event.status === 'ended') return { kind: 'no_event' };
  const track = await trackOf(me);
  if (!track) return { kind: 'no_event' };
  return db.transaction(async (tx): Promise<NextRound> => {
    await tx.execute(sql`select pg_advisory_xact_lock(${event.id})`);
    const [p] = await tx.select().from(eventPlayers).where(and(eq(eventPlayers.eventId, event.id), eq(eventPlayers.studentId, me.id)));
    if (!p || !p.finishedAt || !p.targetId) return { kind: 'not_finished' };

    const pool = await tx
      .select({ studentId: eventPlayers.studentId })
      .from(eventPlayers)
      .innerJoin(students, eq(students.id, eventPlayers.studentId))
      .where(and(eq(eventPlayers.eventId, event.id), visiblePeers(me))); // THE GENDER RULE: same gender only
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

/** Everyone this student has found in any event, newest first. THE GENDER RULE: only same-gender people are ever listed. */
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
  `👀 Someone from the club solved the puzzle and is looking for you${e.meetNote ? ` (${e.meetNote})` : ''}. Say hi when they find you!`;

export type EventView = {
  event: { id: number; name: string; status: 'open' | 'live' | 'ended'; meetNote: string };
  total: number;
  state: 'join' | 'no_partner' | 'play' | 'done';
  stage?: number;
  title?: string;
  blocks?: PromptBlock[];
  reveal?: { name: string; batchYear: number } | null;
  round?: number; // which round the player is in (play)
  rounds?: number; // how many people the player has found so far (done)
};

/** Everything the Mini App needs to draw the event screen. The puzzle answer is never included. */
export async function eventView(me: Student, opts: { openWindow?: boolean } = {}): Promise<EventView | null> {
  const e = await currentEvent();
  if (!e) return null;
  const base = { event: { id: e.id, name: e.name, status: e.status, meetNote: e.meetNote }, total: STAGES };
  const p = await getPlayer(e.id, me.id);
  if (!p) return { ...base, state: 'join' };
  if (p.finishedAt) {
    if (!p.targetId) return { ...base, state: 'no_partner' }; // solved it, but nobody else of the group has joined yet
    const t = await revealTarget(me, p);
    return { ...base, state: 'done', rounds: p.met.length, reveal: t ? { name: t.name, batchYear: t.batchYear } : null };
  }
  if (opts.openWindow) await openAnswerWindow(p.id);
  const z = p.puzzles[p.stage];
  if (!z) {
    // Self-heal if stage slipped past puzzle length without finishedAt.
    const [u] = await db
      .update(eventPlayers)
      .set({ finishedAt: new Date(), awaitingUntil: null })
      .where(eq(eventPlayers.id, p.id))
      .returning();
    const updated = u ?? p;
    if (!updated.targetId) return { ...base, state: 'no_partner' };
    const t = await revealTarget(me, updated);
    return { ...base, state: 'done', rounds: updated.met.length, reveal: t ? { name: t.name, batchYear: t.batchYear } : null };
  }
  return { ...base, total: p.puzzles.length, round: p.met.length + 1, state: 'play', stage: p.stage + 1, title: z.title, blocks: promptBlocks(z.prompt) };
}

/** Small summary for the home banner. */
export async function eventBrief(me: Student) {
  const e = await currentEvent();
  if (!e) return null;
  const p = await getPlayer(e.id, me.id);
  return { name: e.name, status: e.status, joined: !!p, finished: !!p?.finishedAt };
}
