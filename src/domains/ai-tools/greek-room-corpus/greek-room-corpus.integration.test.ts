import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import env from '@/env';
import { RareCharacterSelector } from '@/lib/greek-room-checks';
import { ErrorCode, ok } from '@/lib/types';

import type { GreekRoomChecksBatch, GreekRoomChecksResponse } from '../greek-room-checks.types';
import type { CorpusRequest } from './greek-room-corpus.types';

import { callGreekRoomChecks } from '../greek-room-checks.service';
import { PROJECT } from './greek-room-corpus.fixtures';
import { handleCorpus } from './greek-room-corpus.service';

const { client, database } = await vi.hoisted(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const client = new PGlite();
  return { client, database: drizzle(client) };
});
vi.mock('@/db', () => ({ db: database }));
vi.mock('../greek-room-checks.service', () => ({ callGreekRoomChecks: vi.fn() }));

const checks: CorpusRequest['checks'] = [RareCharacterSelector];
const run = (action: CorpusRequest['action'], chapter = 77, unit = 7) =>
  handleCorpus({ action, checks, project_unit_id: unit, chapter_assignment_id: chapter }, PROJECT);
const upstream = vi.mocked(callGreekRoomChecks);
const exact = '😀e\u0301 ø  ';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const originalVersion = env.GREEK_ROOM_CORPUS_CHECK_VERSION;
const originalDefaults = env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS;
const originalInterval = env.GREEK_ROOM_CORPUS_REFRESH_INTERVAL_MS;

function envelope(batch: GreekRoomChecksBatch): GreekRoomChecksResponse {
  const verse = batch.verses.find(({ text }) => text === exact);
  return {
    job_id: 'job',
    tool: 'greek_room.checks',
    status: 'completed',
    created_at: '2026-12-29T00:00:00Z',
    completed_at: '2026-12-29T00:00:01Z',
    error: null,
    result: {
      lang_code: 'spa',
      scope: 'corpus',
      errors: [],
      version: { greek_room: '0.1.5', greek_room_format: '0.0.4', greek_room_wildebeest: '0.11.5' },
      insufficient_text: !verse,
      findings: verse
        ? [
            {
              selector: RareCharacterSelector,
              check: RareCharacterSelector,
              snt_id: verse.snt_id,
              orig: 'ø',
              span: [[4, 5]],
              severity: 0.9,
              action_menu: [],
              metadata: { source: 'retained' },
            },
          ]
        : [],
    },
  };
}

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE projects (id integer PRIMARY KEY);
    CREATE TABLE project_units (id integer PRIMARY KEY, project_id integer);
    CREATE TABLE chapter_assignments (
      id integer PRIMARY KEY, project_unit_id integer, bible_id integer, book_id integer, chapter_number integer
    );
    CREATE TABLE bible_texts (
      id integer PRIMARY KEY, bible_id integer, book_id integer, chapter_number integer, verse_number integer
    );
    CREATE TABLE translated_verses (
      id serial PRIMARY KEY, project_unit_id integer, bible_text_id integer,
      content text NOT NULL, updated_at timestamp DEFAULT now() NOT NULL
    );
    INSERT INTO projects VALUES (1), (2);
    INSERT INTO project_units VALUES (7, 1), (8, 1), (9, 2);
    INSERT INTO chapter_assignments VALUES (77, 7, 1, 1, 1), (78, 8, 1, 1, 1), (79, 9, 1, 1, 1);
    INSERT INTO bible_texts VALUES (501, 1, 1, 1, 1), (502, 1, 1, 1, 2);
  `);
  const directory = new URL('../../../db/migrations/', import.meta.url);
  const migration = (await readdir(directory)).find((name) =>
    name.endsWith('_greek_room_corpus_results.sql')
  );
  await client.exec(await readFile(new URL(migration!, directory), 'utf8'));
}, 30_000);

beforeEach(async () => {
  env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS = [RareCharacterSelector];
  env.GREEK_ROOM_CORPUS_REFRESH_INTERVAL_MS = 900_000;
  await client.exec('DELETE FROM translated_verses; DELETE FROM greek_room_corpus_results');
  await client.query(
    `INSERT INTO translated_verses (project_unit_id, bible_text_id, content)
      VALUES (7, 501, $1), (7, 502, 'clean'), (8, 501, 'other unit'), (9, 501, 'private')`,
    [exact]
  );
  upstream.mockImplementation(async (batch) => ok(envelope(batch)));
});
afterEach(() => {
  upstream.mockReset();
  env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS = originalDefaults;
  env.GREEK_ROOM_CORPUS_CHECK_VERSION = originalVersion;
  env.GREEK_ROOM_CORPUS_REFRESH_INTERVAL_MS = originalInterval;
});
afterAll(() => client.close());

function withAnyServerClock(result: Awaited<ReturnType<typeof handleCorpus>>) {
  if (!result.ok) return result;
  return {
    ...result,
    data: {
      ...result.data,
      automatic: { ...result.data.automatic, server_now: expect.any(String) },
    },
  };
}

describe('project corpus snapshot', () => {
  it('uses exact saved text from all project units, while returning only the authorized chapter', async () => {
    const scan = await run('automatic');
    expect(scan.ok).toBe(true);
    if (!scan.ok) return;
    expect(upstream.mock.calls[0][0].verses).toEqual([
      { snt_id: '7:501', text: exact },
      { snt_id: '8:501', text: 'other unit' },
      { snt_id: '7:502', text: 'clean' },
    ]);
    expect(scan.data.automatic).toEqual({
      pending: false,
      due_at: null,
      server_now: expect.any(String),
    });
    expect(Date.parse(scan.data.automatic.server_now)).toBeGreaterThanOrEqual(
      Date.parse(scan.data.published!.completed_at)
    );
    expect(scan.data.published?.verses).toEqual([
      { verse_number: 1, text_hash: hash(exact) },
      { verse_number: 2, text_hash: hash('clean') },
    ]);
    expect(scan.data.published?.findings).toMatchObject([
      { verse_number: 1, checked_text: exact, finding: { metadata: { source: 'retained' } } },
    ]);
    expect(await run('automatic')).toEqual(withAnyServerClock(scan));
    expect(upstream).toHaveBeenCalledTimes(1);
    const otherUnit = await run('read', 78, 8);
    expect(otherUnit).toMatchObject({
      data: {
        published: { verses: [{ verse_number: 1, text_hash: hash('other unit') }], findings: [] },
      },
    });
    await expect(run('read', 78, 7)).resolves.toMatchObject({ error: { status: 404 } });
    await expect(run('read', 79, 9)).resolves.toMatchObject({ error: { status: 404 } });
  });

  it('marks a deleted clean verse pending, retains a failed refresh, and publishes insufficient text', async () => {
    const scan = await run('automatic');
    expect(scan.ok).toBe(true);
    if (!scan.ok) return;
    await client.exec(
      'DELETE FROM translated_verses WHERE project_unit_id = 7 AND bible_text_id = 502'
    );
    const pending = await run('automatic');
    expect(pending).toMatchObject({
      data: {
        published: scan.data.published,
        automatic: { pending: true, due_at: expect.any(String) },
      },
    });
    expect(upstream).toHaveBeenCalledTimes(1);

    upstream.mockImplementationOnce(async (batch) => {
      const result = envelope(batch);
      return ok({
        ...result,
        status: 'failed',
        result: null,
        error: { code: 'TOOL_EXECUTION_ERROR', message: 'Internal check failed' },
      });
    });
    await expect(run('manual')).resolves.toMatchObject({ ok: false, error: { status: 502 } });
    await expect(run('read')).resolves.toEqual(withAnyServerClock(pending));

    await client.exec('DELETE FROM translated_verses WHERE project_unit_id IN (7, 8)');
    const insufficient = await run('manual');
    expect(upstream.mock.lastCall?.[0].verses).toEqual([]);
    expect(insufficient).toMatchObject({
      data: {
        published: { insufficient_text: true, findings: [], verses: [] },
        automatic: { pending: false, due_at: null },
      },
    });
  });

  it.each(['published', 'preview'] as const)(
    'reuses a %s batch completed during a manual retry only while its snapshot is current',
    async (mode) => {
      if (mode === 'preview') env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS = [];
      upstream.mockResolvedValueOnce({
        ok: false,
        error: {
          status: 503,
          code: ErrorCode.AI_SERVICE_UNAVAILABLE,
          message: 'Busy',
        },
      });
      const refused = await run('manual');
      expect(refused).toMatchObject({ error: { retry: { completed_at: null } } });
      if (refused.ok || !refused.error.retry) return;
      const retry = refused.error.retry;
      const manualRetry = () =>
        handleCorpus(
          {
            action: 'manual',
            checks,
            project_unit_id: 7,
            chapter_assignment_id: 77,
            retry,
          },
          PROJECT
        );

      const published = await run('manual');
      expect(published).toMatchObject({ data: { [mode]: { insufficient_text: false } } });
      await expect(manualRetry()).resolves.toEqual(withAnyServerClock(published));
      expect(upstream).toHaveBeenCalledTimes(2);

      await client.exec(
        "UPDATE translated_verses SET content = 'edited' WHERE bible_text_id = 502"
      );
      await manualRetry();
      expect(upstream).toHaveBeenCalledTimes(3);
      await run('manual');
      expect(upstream).toHaveBeenCalledTimes(4);

      env.GREEK_ROOM_CORPUS_CHECK_VERSION = 'different-version';
      await manualRetry();
      expect(upstream).toHaveBeenCalledTimes(5);
    }
  );

  it('isolates manual previews and invalidates results from a previous check version', async () => {
    env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS = [];
    await expect(run('automatic')).resolves.toMatchObject({
      data: { preview: null, published: null, automatic: { pending: false, due_at: null } },
    });
    expect(upstream).not.toHaveBeenCalled();
    await expect(run('manual')).resolves.toMatchObject({
      data: { preview: { insufficient_text: false }, published: null },
    });
    env.GREEK_ROOM_CORPUS_DEFAULT_CHECKS = [RareCharacterSelector];
    await expect(run('read')).resolves.toMatchObject({
      data: { preview: null, published: null, automatic: { pending: true } },
    });
    await run('automatic');
    env.GREEK_ROOM_CORPUS_CHECK_VERSION = 'updated';
    await expect(run('read')).resolves.toMatchObject({
      data: { preview: null, published: null, automatic: { pending: true } },
    });
  });
});
