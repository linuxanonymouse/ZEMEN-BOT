import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { languages, questions, tracks } from '../db/schema.js';
import { QuestionItem } from './questionTemplate.js';
import { defaultReward } from './xp.js';

export const CATALOG: Record<string, string[]> = {
  'Full Stack': ['HTML', 'CSS', 'JavaScript', 'TypeScript', 'Node.js', 'SQL', 'React'],
  Cyber: ['Networking', 'Linux/Bash', 'Python for Security', 'Web Security', 'Cryptography'],
  AI: ['Python', 'NumPy/Pandas', 'Machine Learning', 'Deep Learning'],
};

/** Idempotently seeds tracks and languages so a fresh database works immediately on startup. */
export async function seedCatalog() {
  for (const [trackName, langs] of Object.entries(CATALOG)) {
    await db.insert(tracks).values({ name: trackName }).onConflictDoNothing();
    const [t] = await db.select().from(tracks).where(eq(tracks.name, trackName));
    if (!t) throw new Error(`track ${trackName} missing`);
    let order = 0;
    for (const name of langs) {
      await db.insert(languages).values({ trackId: t.id, name, orderNo: order++ }).onConflictDoNothing();
    }
  }
}

/** Seeds sample + generated questions once automatically so Docker needs no manual import step. */
export async function seedSampleQuestionsIfEmpty() {
  const [{ n }] = (await db.select({ n: count() }).from(questions)) as [{ n: number }];
  if (n >= 200) return 0;

  const langs = await db.select().from(languages);
  const langByName = new Map(langs.map((l) => [l.name.toLowerCase(), l.id]));

  const files = ['data/questions/sample.json', 'data/questions/generated.json'];
  const rows: (typeof questions.$inferInsert)[] = [];

  for (const rel of files) {
    try {
      const raw = JSON.parse(await readFile(path.resolve(rel), 'utf8'));
      const items = z.array(z.unknown()).parse(raw);
      for (const item of items) {
        const p = QuestionItem.safeParse(item);
        if (!p.success || !p.data.external_id) continue;
        const langId = langByName.get(p.data.language.trim().toLowerCase());
        if (!langId) continue;
        rows.push({
          externalId: p.data.external_id,
          languageId: langId,
          difficulty: p.data.difficulty,
          prompt: p.data.prompt,
          options: p.data.options,
          answerKey: p.data.answer,
          hints: p.data.hints,
          conceptTip: p.data.concept_tip,
          snippet: p.data.snippet,
          snippetLang: p.data.snippet_lang,
          integrationNote: p.data.integration_note,
          xpReward: p.data.xp_reward ?? defaultReward(p.data.difficulty),
          status: 'approved',
          source: 'seed',
        });
      }
    } catch {
      /* file optional */
    }
  }

  for (let i = 0; i < rows.length; i += 200) {
    await db.insert(questions).values(rows.slice(i, i + 200)).onConflictDoNothing();
  }
  return rows.length;
}
