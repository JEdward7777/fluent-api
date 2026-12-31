import { createHash } from 'node:crypto';
import * as HttpStatusCodes from 'stoker/http-status-codes';

import type { ProjectWithLanguageNames } from '@/domains/projects/projects.types';
import type { DbTransaction, Result } from '@/lib/types';

import env from '@/env';
import { ErrorCode, ok } from '@/lib/types';

import type {
  CorpusChapterData,
  CorpusRequest,
  CorpusResponse,
  CorpusRetry,
} from './greek-room-corpus.types';

import { callGreekRoomChecks } from '../greek-room-checks.service';
import * as repo from './greek-room-corpus.repository';

type UpstreamFailure = Extract<Awaited<ReturnType<typeof callGreekRoomChecks>>, { ok: false }>;
type CorpusError =
  | (UpstreamFailure['error'] & { retry?: CorpusRetry })
  | {
      code: typeof ErrorCode.NOT_FOUND;
      status: typeof HttpStatusCodes.NOT_FOUND;
      message: string;
      retryAfter?: never;
      retry?: never;
    };

type CorpusResult = Result<CorpusResponse, CorpusError>;
type CorpusKey = Parameters<typeof repo.readChapter>[0];
type ChapterRow = Awaited<ReturnType<typeof repo.readChapter>>;

function toChapter(row: ChapterRow): CorpusResponse['published'] {
  if (!row) return null;
  return {
    completed_at: row.completedAt.toISOString(),
    insufficient_text: row.insufficientText,
    verses: row.chapter?.verses ?? [],
    findings: row.chapter?.findings ?? [],
  };
}

function fingerprintOf(verses: Awaited<ReturnType<typeof repo.captureSavedVerses>>) {
  return createHash('sha256')
    .update(verses.map((verse) => verse.rowRevision).join('\n'))
    .digest('hex');
}

function failed(message: string): UpstreamFailure {
  return {
    ok: false,
    error: {
      code: ErrorCode.AI_SERVICE_UNAVAILABLE,
      status: HttpStatusCodes.BAD_GATEWAY,
      message,
    },
  };
}

export async function handleCorpus(
  request: CorpusRequest,
  project: ProjectWithLanguageNames
): Promise<CorpusResult> {
  const chapterKey = await repo.getChapterKey(
    project.id,
    request.project_unit_id,
    request.chapter_assignment_id
  );
  if (chapterKey == null) {
    return {
      ok: false,
      error: {
        code: ErrorCode.NOT_FOUND,
        status: HttpStatusCodes.NOT_FOUND,
        message: 'Chapter not found',
      },
    };
  }

  const chapter = chapterKey;
  const defaults = env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS ?? [];
  const key = (checks: CorpusRequest['checks'], preview: boolean): CorpusKey => ({
    projectId: project.id,
    version: `${env.GREEK_ROOM_CORPUS_CHECK_VERSION}:${project.targetLanguageId}`,
    selectors: [...checks].sort().join(','),
    preview,
  });
  const publishedKey = key(defaults, false);
  const previewKey = key(request.checks, true);
  const hasPreview = request.checks.length > 0 && previewKey.selectors !== publishedKey.selectors;

  async function readStatus(tx?: DbTransaction): Promise<CorpusResponse> {
    const [published, preview, fingerprint] = await Promise.all([
      defaults.length ? repo.readChapter(publishedKey, chapter, tx) : null,
      hasPreview ? repo.readChapter(previewKey, chapter, tx) : null,
      defaults.length ? repo.getCurrentFingerprint(project.id, tx) : null,
    ]);
    const pending = defaults.length > 0 && (!published || published.fingerprint !== fingerprint);
    const dueAt = published
      ? new Date(published.completedAt.getTime() + env.GREEK_ROOM_CORPUS_REFRESH_INTERVAL_MS)
      : new Date(0);
    return {
      published: toChapter(published),
      preview: toChapter(preview),
      automatic: {
        pending,
        due_at: pending ? dueAt.toISOString() : null,
        server_now: new Date().toISOString(),
      },
    };
  }

  if (request.action === 'read' || (request.action === 'automatic' && !defaults.length)) {
    return ok(await readStatus());
  }

  const checks = request.action === 'automatic' ? defaults : request.checks;
  const resultKey = request.action === 'manual' && hasPreview ? previewKey : publishedKey;
  const batchKey = JSON.stringify(resultKey);
  const matchingRetry = request.retry?.batch_key === batchKey ? request.retry : undefined;
  // Observe the batch before attempting the lock, so a completion between a refusal and
  // the retry can be recognized. Retain the original observation throughout the attempt.
  const retry =
    request.action === 'manual'
      ? (matchingRetry ?? {
          batch_key: batchKey,
          completed_at:
            (await repo.readChapter(resultKey, chapter))?.completedAt.toISOString() ?? null,
        })
      : undefined;
  const result = await repo.withProjectScan(project.id, async (tx): Promise<CorpusResult> => {
    if (request.action === 'automatic') {
      const status = await readStatus(tx);
      if (
        !status.automatic.due_at ||
        Date.parse(status.automatic.due_at) > Date.parse(status.automatic.server_now)
      ) {
        return ok(status);
      }
    }

    const saved = await repo.captureSavedVerses(project.id, tx);
    const fingerprint = fingerprintOf(saved);
    if (retry) {
      const latest = await repo.readChapter(resultKey, chapter, tx);
      if (
        latest?.fingerprint === fingerprint &&
        latest.completedAt.toISOString() !== retry.completed_at
      ) {
        return ok(await readStatus(tx));
      }
    }
    saved.sort(
      (a, b) =>
        a.bookId - b.bookId ||
        a.chapterNumber - b.chapterNumber ||
        a.verseNumber - b.verseNumber ||
        a.bibleId - b.bibleId ||
        a.projectUnitId - b.projectUnitId
    );
    const id = (verse: (typeof saved)[number]) => `${verse.projectUnitId}:${verse.bibleTextId}`;
    const verseById = new Map(saved.map((verse) => [id(verse), verse]));
    // Keep the database lock through upstream completion and publication, even
    // when the requesting browser has since left the chapter.
    const upstream = await callGreekRoomChecks(
      {
        scope: 'corpus',
        checks,
        verses: saved.map((verse) => ({ snt_id: id(verse), text: verse.content })),
      },
      project,
      { tx }
    );
    if (!upstream.ok) {
      return upstream.error.status === HttpStatusCodes.SERVICE_UNAVAILABLE
        ? { ok: false, error: { ...upstream.error, retry } }
        : upstream;
    }
    const batch = upstream.data.result;
    if (
      !batch ||
      batch.scope !== 'corpus' ||
      batch.errors.length ||
      (batch.insufficient_text && batch.findings.length)
    ) {
      return failed('Greek Room corpus check failed');
    }

    const chapters: Record<string, CorpusChapterData> = {};
    for (const verse of saved) {
      const chapterData = (chapters[repo.chapterKey(verse)] ??= { verses: [], findings: [] });
      chapterData.verses.push({ verse_number: verse.verseNumber, text_hash: verse.textHash });
    }
    for (const finding of batch.findings) {
      const verse = verseById.get(finding.snt_id);
      if (!verse || !checks.includes(finding.selector)) {
        return failed('Greek Room returned a finding outside the corpus batch');
      }
      chapters[repo.chapterKey(verse)].findings.push({
        verse_number: verse.verseNumber,
        checked_text: verse.content,
        finding,
      });
    }

    await repo.publish(
      resultKey,
      {
        fingerprint,
        completedAt: new Date(),
        insufficientText: batch.insufficient_text,
        chapters,
        providerVersion: batch.version,
      },
      tx
    );
    return ok(await readStatus(tx));
  });
  return (
    result ?? {
      ok: false,
      error: {
        code: ErrorCode.AI_SERVICE_UNAVAILABLE,
        status: HttpStatusCodes.SERVICE_UNAVAILABLE,
        message: 'A Greek Room corpus refresh is already running for this project',
        retryAfter: '1',
        retry,
      },
    }
  );
}
