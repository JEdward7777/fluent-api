import { and, eq, sql } from 'drizzle-orm';

import type { DbTransaction } from '@/lib/types';

import { db } from '@/db';
import {
  bible_texts,
  chapter_assignments,
  greek_room_corpus_results,
  project_units,
  translated_verses,
} from '@/db/schema';

import type { CorpusChapterData } from './greek-room-corpus.types';

type Executor = Pick<DbTransaction, 'select' | 'insert' | 'execute'>;
type ResultRow = typeof greek_room_corpus_results.$inferInsert;
type ResultKey = Pick<ResultRow, 'projectId' | 'selectors' | 'version' | 'preview'>;

const corpus = greek_room_corpus_results;

// Prefix each PostgreSQL advisory lock with a namespace reserved for Greek Room corpus checks.
const corpusLockNamespace = 0x47524343;

export async function withProjectScan<T>(
  projectId: number,
  scan: (tx: DbTransaction) => Promise<T>
): Promise<T | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        acquired: sql<boolean>`pg_try_advisory_xact_lock(${corpusLockNamespace}, ${projectId})`,
      })
      .from(sql`(VALUES (1)) AS lock_request`);
    return row?.acquired ? scan(tx) : null;
  });
}

export async function getChapterKey(projectId: number, projectUnitId: number, chapterId: number) {
  const [chapter] = await db
    .select({
      bibleId: chapter_assignments.bibleId,
      bookId: chapter_assignments.bookId,
      chapterNumber: chapter_assignments.chapterNumber,
    })
    .from(chapter_assignments)
    .innerJoin(project_units, eq(project_units.id, chapter_assignments.projectUnitId))
    .where(
      and(
        eq(project_units.projectId, projectId),
        eq(chapter_assignments.id, chapterId),
        eq(chapter_assignments.projectUnitId, projectUnitId)
      )
    );

  return chapter ? chapterKey({ projectUnitId, ...chapter }) : null;
}

export function chapterKey(verse: {
  projectUnitId: number;
  bibleId: number;
  bookId: number;
  chapterNumber: number;
}) {
  return `${verse.projectUnitId}:${verse.bibleId}:${verse.bookId}:${verse.chapterNumber}`;
}

const textHash = sql<string>`encode(sha256(convert_to(${translated_verses.content}, 'UTF8')), 'hex')`;
// Each ordered row contributes a prefix and fixed-width text digest. The row version
// detects saves that return a verse to the same bytes, and the ID detects replacements.
const rowRevision = sql<string>`concat_ws(':',
  ${translated_verses.projectUnitId}, ${translated_verses.bibleTextId}, ${translated_verses.id},
  ${translated_verses.updatedAt}, ${textHash}
)`;

export function captureSavedVerses(projectId: number, tx: DbTransaction) {
  // One statement captures all text, metadata and revisions at one MVCC snapshot.
  return tx
    .select({
      id: translated_verses.id,
      projectUnitId: translated_verses.projectUnitId,
      bibleTextId: translated_verses.bibleTextId,
      content: translated_verses.content,
      bibleId: bible_texts.bibleId,
      bookId: bible_texts.bookId,
      chapterNumber: bible_texts.chapterNumber,
      verseNumber: bible_texts.verseNumber,
      textHash,
      rowRevision,
    })
    .from(project_units)
    .innerJoin(translated_verses, eq(translated_verses.projectUnitId, project_units.id))
    .innerJoin(bible_texts, eq(translated_verses.bibleTextId, bible_texts.id))
    .where(eq(project_units.projectId, projectId))
    .orderBy(translated_verses.id);
}

export async function getCurrentFingerprint(projectId: number, executor: Executor = db) {
  const [row] = await executor
    .select({
      fingerprint: sql<string>`encode(sha256(convert_to(
      coalesce(string_agg(${rowRevision}, E'\\n' ORDER BY ${translated_verses.id}), ''), 'UTF8'
    )), 'hex')`,
    })
    .from(project_units)
    .innerJoin(translated_verses, eq(translated_verses.projectUnitId, project_units.id))
    .where(eq(project_units.projectId, projectId));
  return row.fingerprint;
}

export async function readChapter(key: ResultKey, chapter: string, executor: Executor = db) {
  const rows = await executor
    .select({
      fingerprint: corpus.fingerprint,
      completedAt: corpus.completedAt,
      insufficientText: corpus.insufficientText,
      chapter: sql<CorpusChapterData | null>`${corpus.chapters} -> ${chapter}::text`,
    })
    .from(corpus)
    .where(
      and(
        eq(corpus.projectId, key.projectId),
        eq(corpus.selectors, key.selectors),
        eq(corpus.version, key.version),
        eq(corpus.preview, key.preview)
      )
    );
  return rows.at(0) ?? null;
}

export async function publish(
  key: ResultKey,
  data: Omit<ResultRow, keyof ResultKey>,
  tx: DbTransaction
) {
  await tx
    .insert(corpus)
    .values({ ...key, ...data })
    .onConflictDoUpdate({
      target: [corpus.projectId, corpus.selectors, corpus.version, corpus.preview],
      set: data,
    });
}
