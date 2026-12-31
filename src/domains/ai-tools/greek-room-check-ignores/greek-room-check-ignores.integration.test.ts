import { readdir, readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { changeIgnores, readIgnores } from './greek-room-check-ignores.service';

const { client, database } = await vi.hoisted(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const client = new PGlite();
  return { client, database: drizzle(client) };
});

vi.mock('@/db', () => ({ db: database }));

const target = {
  project_unit_id: 7,
  check: 'punctuation:space:before-comma',
  orig: ' ,',
};
const verse = 'JHN 1:1';
const nextChapter = 'JHN 2:1';
const read = () => readIgnores(1, 2);

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE users (id integer PRIMARY KEY);
    CREATE TABLE projects (id integer PRIMARY KEY);
    INSERT INTO users VALUES (1), (2);
    INSERT INTO projects VALUES (2), (3);
  `);
  const directory = new URL('../../../db/migrations/', import.meta.url);
  const migration = (await readdir(directory)).find((name) =>
    name.endsWith('_greek_room_check_ignores.sql')
  );
  await client.exec(await readFile(new URL(migration!, directory), 'utf8'));
}, 30_000);

beforeEach(async () => {
  await client.exec('DELETE FROM greek_room_check_ignores');
});

afterAll(async () => {
  await client.close();
});

describe('personal project check ignore persistence', () => {
  it('isolates users, projects, check ids and exact text including Unicode, whitespace and NUL', async () => {
    const identities = [
      target,
      { ...target, check: 'punctuation:unexpected:comma' },
      { ...target, orig: ',' },
      { ...target, orig: '\t,' },
      { ...target, orig: 'é' },
      { ...target, orig: 'e\u0301' },
      { ...target, orig: 'É' },
      { ...target, orig: '\u0000' },
    ];
    await Promise.all(
      identities.map((entry) => changeIgnores(1, 2, { ...entry, action: 'ignore_project' }))
    );
    const snapshot = await read();
    expect(snapshot.revision).toBe(identities.length);
    expect(snapshot.rules).toHaveLength(identities.length);
    expect(snapshot.rules).toEqual(
      expect.arrayContaining(
        identities.map(({ check, orig }) => ({ check, orig, snt_id: null, verdict: 'ignore' }))
      )
    );
    await changeIgnores(1, 2, { ...target, action: 'stop_ignoring_project' });
    expect((await read()).rules).toHaveLength(identities.length - 1);
    expect(await readIgnores(2, 2)).toEqual({ revision: 0, rules: [] });
    expect(await readIgnores(1, 3)).toEqual({ revision: 0, rules: [] });
  });

  it('reapplies across chapters while preserving explicit verse ignores', async () => {
    await changeIgnores(1, 2, { ...target, action: 'ignore_verse', snt_id: nextChapter });
    await changeIgnores(1, 2, { ...target, action: 'ignore_project' });
    await changeIgnores(1, 2, {
      ...target,
      action: 'undo_verse',
      snt_id: verse,
      legitimate: false,
    });
    expect((await read()).rules).toEqual([
      { check: target.check, orig: target.orig, snt_id: nextChapter, verdict: 'ignore' },
      { check: target.check, orig: target.orig, snt_id: null, verdict: 'ignore' },
      { check: target.check, orig: target.orig, snt_id: verse, verdict: 'surface' },
    ]);
    await changeIgnores(1, 2, { ...target, action: 'ignore_project' });
    expect((await read()).rules.map((rule) => rule.snt_id)).toEqual([nextChapter, null]);
    await changeIgnores(1, 2, { ...target, action: 'stop_ignoring_project' });
    expect((await read()).rules.map((rule) => rule.snt_id)).toEqual([nextChapter]);
  });

  it('removes a local rule on undo and can override a legitimate default', async () => {
    await changeIgnores(1, 2, { ...target, action: 'ignore_verse', snt_id: verse });
    const undo = { ...target, action: 'undo_verse', snt_id: verse, legitimate: false } as const;
    await changeIgnores(1, 2, undo);
    expect((await read()).rules).toEqual([]);
    await changeIgnores(1, 2, { ...undo, legitimate: true });
    expect((await read()).rules).toEqual([
      { check: target.check, orig: target.orig, snt_id: verse, verdict: 'surface' },
    ]);
  });
});
