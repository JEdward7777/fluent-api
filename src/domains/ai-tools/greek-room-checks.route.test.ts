import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectWithLanguageNames } from '@/domains/projects/projects.types';
import type { Grant, User } from '@/lib/types';

import { getLanguageById } from '@/domains/languages/languages.service';
import { getProjectById, getProjectIdByUnitId } from '@/domains/projects/projects.service';
import { resolveIsProjectMember } from '@/domains/projects/users/project-users.service';
import env from '@/env';
import { RareCharacterSelector } from '@/lib/greek-room-checks';
import { PERMISSIONS } from '@/lib/permissions';
import { err, ErrorCode, ok } from '@/lib/types';
import { authenticate } from '@/middlewares/authenticate';
import { server } from '@/server/server';

import {
  changeSnapshot,
  readSnapshot,
} from './greek-room-check-ignores/greek-room-check-ignores.repository';
import './ai-tools.route';
import './greek-room-check-ignores/greek-room-check-ignores.route';

vi.mock('./greek-room-check-ignores/greek-room-check-ignores.repository', () => ({
  changeSnapshot: vi.fn(),
  readSnapshot: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('@/middlewares/authenticate', () => ({ authenticate: vi.fn() }));
vi.mock('@/domains/languages/languages.service', () => ({ getLanguageById: vi.fn() }));
vi.mock('@/domains/projects/projects.service', () => ({
  getProjectById: vi.fn(),
  getProjectIdByUnitId: vi.fn(),
}));
vi.mock('@/domains/projects/users/project-users.service', () => ({
  resolveIsProjectMember: vi.fn(),
}));
vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

const PROJECT_UNIT_ID = 8;
const PROJECT_ID = 4;
const PROJECT = {
  id: PROJECT_ID,
  name: 'Test Project',
  organization: 1,
  sourceLanguageId: 1,
  targetLanguageId: 2,
  sourceLanguageName: 'English',
  targetLanguageName: 'Spanish',
  sourceName: 'Test Bible',
  isActive: true,
  status: 'active',
  createdBy: 1,
  createdAt: new Date('2024-01-01T00:00:00Z'),
  updatedAt: new Date('2024-01-01T00:00:00Z'),
  metadata: {},
  sourceBibleId: null,
  pericopeSetId: null,
  lastActivityAt: null,
  lastChapterActivity: null,
  chapterStatusCounts: {},
  milestoneCount: 0,
  workflowConfig: [],
} satisfies ProjectWithLanguageNames;

function setUser(grants: Grant[]) {
  const user: User = {
    id: 1,
    email: 'translator@example.com',
    roleName: 'translator',
    organization: PROJECT.organization,
    status: 'verified',
    grants,
  };
  vi.mocked(authenticate).mockImplementation(async (c, next) => {
    c.set('user', user);
    await next();
  });
}

const CHECKS_PATH = '/ai/tools/greek-room/checks';
const VALID_CHECKS = {
  scope: 'passage',
  project_unit_id: PROJECT_UNIT_ID,
  checks: ['GreekRoom:Wildebeest:punctuation:unexpected', 'GreekRoom:Wildebeest:script'],
  verses: [
    { snt_id: 'JHN 1:1', text: 'Try | this,. 👍' },
    { snt_id: 'JHN 1:2', text: 'Light аnd day' },
  ],
};
const LANGUAGE = {
  id: PROJECT.targetLanguageId,
  langName: 'Spanish',
  langNameLocalized: 'Español',
  langCodeIso6393: 'spa',
  scriptDirection: 'ltr' as const,
  updatedAt: null,
};
const PROJECT_GRANT = {
  orgId: PROJECT.organization,
  projectId: PROJECT.id,
  permissions: new Set([PERMISSIONS.AI_TOOLS_USE, PERMISSIONS.PROJECT_VIEW]),
};

function postChecks(body: unknown = VALID_CHECKS, signal?: AbortSignal) {
  return server.request(CHECKS_PATH, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: env.FRONTEND_URL },
    body: JSON.stringify(body),
    signal,
  });
}

function buildChecksEnvelope() {
  return {
    job_id: '11111111-1111-1111-1111-111111111111',
    created_at: '2026-06-02T00:00:00.000Z',
    completed_at: '2026-06-02T00:00:01.000Z',
    error: null,
    tool: 'greek_room.checks',
    status: 'completed',
    result: {
      lang_code: 'spa',
      scope: 'passage',
      findings: [
        {
          selector: 'GreekRoom:Wildebeest:script',
          check: 'script:mixed',
          snt_id: 'JHN 1:2',
          orig: 'аnd',
          span: [[6, 9]],
          severity: 0.6,
          minority_script: 'Cyrillic',
          minority_script_span: [[6, 7]],
          scripts: ['Latin', 'Cyrillic'],
          action_menu: [{ substitute: 'and', confidence: 0.8 }],
          metadata: { retained: [{ value: true }] },
        },
      ],
      errors: [
        {
          provider: 'wildebeest',
          checks: ['GreekRoom:Wildebeest:punctuation:unexpected'],
          code: 'provider_failed',
          message: 'One check failed',
        },
      ],
      version: {
        greek_room: 'pinned',
        greek_room_format: '0.0.4',
        greek_room_wildebeest: 'pinned',
      },
      insufficient_text: false,
    },
  };
}

describe('POST /ai/tools/greek-room/checks', () => {
  const fetchUpstream = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.clearAllMocks();
    fetchUpstream.mockReset();
    vi.stubGlobal('fetch', fetchUpstream);
    setUser([PROJECT_GRANT]);
    vi.mocked(getProjectById).mockResolvedValue(ok(PROJECT));
    vi.mocked(getProjectIdByUnitId).mockImplementation(async (id) =>
      id === PROJECT_UNIT_ID ? ok({ projectId: PROJECT_ID }) : err(ErrorCode.PROJECT_UNIT_NOT_FOUND)
    );
    vi.mocked(resolveIsProjectMember).mockResolvedValue(true);
    vi.mocked(getLanguageById).mockResolvedValue(ok(LANGUAGE));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('forwards the server-derived project and language and preserves the inline job', async () => {
    const envelope = buildChecksEnvelope();
    fetchUpstream.mockResolvedValue(Response.json(envelope));

    const response = await postChecks();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(envelope);
    expect(getLanguageById).toHaveBeenCalledWith(PROJECT.targetLanguageId, undefined);
    const [url, request] = fetchUpstream.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toMatch(/\/tools\/greek-room\/checks$/);
    expect(request?.headers).toMatchObject({ 'X-API-Key': env.FLUENT_AI_KEY });
    expect(JSON.parse(String(request?.body))).toEqual({
      lang_code: 'spa',
      lang_name: 'Spanish',
      project_id: String(PROJECT_ID),
      project_name: PROJECT.name,
      scope: VALID_CHECKS.scope,
      checks: VALID_CHECKS.checks,
      verses: VALID_CHECKS.verses,
    });
  });

  it('relays terminal failed jobs with their structured error details', async () => {
    const envelope = {
      ...buildChecksEnvelope(),
      status: 'failed',
      result: null,
      error: { code: 'TOOL_EXECUTION_ERROR', message: 'Failed', details: { errors: [{}] } },
    };
    fetchUpstream.mockResolvedValue(Response.json(envelope));

    const response = await postChecks();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(envelope);
  });

  it.each([
    { checks: ['GreekRoom:Wildebeest'] },
    { checks: [RareCharacterSelector] },
    { checks: [] },
    { checks: VALID_CHECKS.checks.concat(VALID_CHECKS.checks) },
    { scope: 'corpus' },
    { lang_code: 'eng' },
    { project_id: PROJECT_ID },
    { verses: [] },
    { verses: [VALID_CHECKS.verses[0], VALID_CHECKS.verses[0]] },
    { verses: [{ snt_id: ' broken ', text: 'draft' }] },
    { verses: [{ snt_id: 'JHN 1:1', text: '\uD800' }] },
    { verses: [{ snt_id: 'JHN 1:1', text: 'draft', metadata: {} }] },
  ])('rejects invalid input %j before calling Fluent AI', async (overrides) => {
    const response = await postChecks({ ...VALID_CHECKS, ...overrides });

    expect(response.status).toBe(400);
    expect(getLanguageById).not.toHaveBeenCalled();
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    vi.mocked(authenticate).mockImplementation(async (_c, next) => next());
    expect((await postChecks()).status).toBe(401);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('requires scoped AI tools permission even for a project member with read access', async () => {
    setUser([
      { ...PROJECT_GRANT, permissions: new Set([PERMISSIONS.PROJECT_VIEW]) },
      { ...PROJECT_GRANT, projectId: PROJECT_UNIT_ID },
      { ...PROJECT_GRANT, orgId: PROJECT.organization + 1, projectId: null },
    ]);

    expect((await postChecks()).status).toBe(403);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('requires project membership even when the grant permits reading and using AI tools', async () => {
    vi.mocked(resolveIsProjectMember).mockResolvedValue(false);

    expect((await postChecks()).status).toBe(403);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown unit or an unreadable project', async () => {
    expect((await postChecks({ ...VALID_CHECKS, project_unit_id: 999 })).status).toBe(404);
    setUser([{ ...PROJECT_GRANT, projectId: PROJECT_UNIT_ID }]);
    vi.mocked(resolveIsProjectMember).mockResolvedValue(false);
    expect((await postChecks()).status).toBe(404);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it.each([null, ''])('uses the unknown language fallback for an ISO code of %j', async (code) => {
    vi.mocked(getLanguageById).mockResolvedValue(ok({ ...LANGUAGE, langCodeIso6393: code }));
    fetchUpstream.mockResolvedValue(Response.json(buildChecksEnvelope()));

    expect((await postChecks()).status).toBe(200);
    expect(JSON.parse(String(fetchUpstream.mock.calls[0]?.[1]?.body))).toMatchObject({
      lang_code: '<unknown>',
      lang_name: 'Spanish',
    });
  });

  it('returns 500 when the project language record cannot be loaded', async () => {
    vi.mocked(getLanguageById).mockResolvedValue(err(ErrorCode.LANGUAGE_NOT_FOUND));

    expect((await postChecks()).status).toBe(500);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('allows browser preflight from an allowed origin', async () => {
    const response = await server.request(CHECKS_PATH, {
      method: 'OPTIONS',
      headers: {
        Origin: env.FRONTEND_URL,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(env.FRONTEND_URL);
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBe('true');
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(response.headers.get('Access-Control-Allow-Headers')?.toLowerCase()).toBe(
      'authorization,content-type'
    );
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it.each(['001', 'Wed, 21 Oct 2026 07:28:00 GMT', null])(
    'preserves and exposes the upstream Retry-After header %s on a 503',
    async (retryAfter) => {
      const upstream = new Response('busy', {
        status: 503,
        headers: retryAfter === null ? undefined : { 'Retry-After': retryAfter },
      });
      fetchUpstream.mockResolvedValue(upstream);

      const response = await postChecks();

      expect(response.status).toBe(503);
      expect(response.headers.get('Retry-After')).toBe(upstream.headers.get('Retry-After'));
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(env.FRONTEND_URL);
      expect(response.headers.get('Access-Control-Expose-Headers')?.split(/,\s*/)).toEqual(
        expect.arrayContaining(['Retry-After', 'set-auth-token', 'ETag'])
      );
    }
  );

  it.each([
    () => new Response('upstream validation failed', { status: 422 }),
    () => new Response('upstream tool timeout', { status: 502 }),
    () => new Response('not JSON'),
    () => Response.json({ tool: 'other.check' }),
  ])('maps other upstream failures to 502 without backoff headers', async (buildResponse) => {
    fetchUpstream.mockResolvedValue(buildResponse());

    const response = await postChecks();

    expect(response.status).toBe(502);
    expect(response.headers.get('Retry-After')).toBeNull();
  });

  it('applies a deadline while reading the upstream response body', async () => {
    const deadline = new AbortController();
    using timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    expect(timeout).not.toHaveBeenCalled();
    fetchUpstream.mockImplementation(async (_url, options) => {
      const stream = new ReadableStream({
        start(controller) {
          options?.signal?.addEventListener('abort', () =>
            controller.error(options.signal?.reason)
          );
          queueMicrotask(() =>
            deadline.abort(new DOMException('Deadline elapsed', 'TimeoutError'))
          );
        },
      });
      return new Response(stream);
    });

    const response = await postChecks(undefined, new AbortController().signal);

    expect(response.status).toBe(504);
    expect(response.headers.get('Retry-After')).toBeNull();
  });

  it('cancels the upstream fetch when the request is aborted', async () => {
    const request = new AbortController();
    const { promise: started, resolve: markStarted } = Promise.withResolvers<AbortSignal>();
    fetchUpstream.mockImplementation(async (_url, options) => {
      const signal = options!.signal!;
      markStarted(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason))
      );
    });

    const pending = postChecks(undefined, request.signal);
    const upstreamSignal = await started;
    request.abort();

    expect(upstreamSignal.aborted).toBe(true);
    const response = await pending;
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: 'Greek Room checks request was aborted' });
  });
});

describe('personal Greek Room check ignores', () => {
  const path = '/ai/tools/greek-room/ignores';
  const identity = { project_unit_id: PROJECT_UNIT_ID };
  const command = { ...identity, action: 'ignore_project', check: 'script:mixed', orig: ' а ' };
  const request = (method: 'POST' | 'PATCH', body: unknown) =>
    server.request(method === 'POST' ? `${path}/query` : path, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: env.FRONTEND_URL },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    vi.resetAllMocks();
    setUser([PROJECT_GRANT]);
    vi.mocked(getProjectById).mockResolvedValue(ok(PROJECT));
    vi.mocked(getProjectIdByUnitId).mockResolvedValue(ok({ projectId: PROJECT_ID }));
    vi.mocked(resolveIsProjectMember).mockResolvedValue(true);
    vi.mocked(readSnapshot).mockResolvedValue({ revision: 0, rules: [] });
    vi.mocked(changeSnapshot).mockImplementation(async (_user, _project, change) =>
      ok({ revision: 1, rules: change([]) })
    );
  });

  it('reads and writes only the authenticated user and the project resolved from their unit', async () => {
    const before = await request('POST', identity);
    expect(before.status).toBe(200);
    expect(before.headers.get('Cache-Control')).toBe('no-store');
    expect(await before.json()).toEqual({ revision: 0, rules: [] });
    expect(readSnapshot).toHaveBeenCalledWith(1, PROJECT_ID);

    const updated = await request('PATCH', command);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toEqual({
      revision: 1,
      rules: [{ check: command.check, orig: command.orig, snt_id: null, verdict: 'ignore' }],
    });
    expect(changeSnapshot).toHaveBeenCalledWith(1, PROJECT_ID, expect.any(Function));
  });

  it.each(['POST', 'PATCH'] as const)(
    'requires scoped grants and membership on %s',
    async (method) => {
      const body = method === 'POST' ? identity : command;
      const wrongProjectGrant = { ...PROJECT_GRANT, projectId: PROJECT_ID + 1 };
      setUser([wrongProjectGrant]);
      expect((await request(method, body)).status).toBe(403);

      setUser([PROJECT_GRANT]);
      vi.mocked(resolveIsProjectMember).mockResolvedValue(false);
      expect((await request(method, body)).status).toBe(403);
      expect(readSnapshot).not.toHaveBeenCalled();
      expect(changeSnapshot).not.toHaveBeenCalled();
    }
  );

  it.each([
    { orig: '' },
    { check: '' },
    { check: 'GreekRoom:Owl:RepeatedWords' },
    { project_id: PROJECT_ID },
    { user_id: 2 },
    { action: 'ignore_verse', snt_id: '' },
  ])('rejects invalid or additional fields %o', async (changes) => {
    expect((await request('PATCH', { ...command, ...changes })).status).toBe(400);
    expect(changeSnapshot).not.toHaveBeenCalled();
  });

  it('returns 500 on failed reads and writes', async () => {
    vi.mocked(readSnapshot).mockRejectedValue(new Error('read failed'));
    vi.mocked(changeSnapshot).mockRejectedValue(new Error('transaction failed'));
    expect((await request('POST', identity)).status).toBe(500);
    expect((await request('PATCH', command)).status).toBe(500);
  });
});
