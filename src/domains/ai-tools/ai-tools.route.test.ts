import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectWithLanguageNames } from '@/domains/projects/projects.types';

import { getLanguageById } from '@/domains/languages/languages.service';
import * as projectsService from '@/domains/projects/projects.service';
import * as projectUsersService from '@/domains/projects/users/project-users.service';
import { findGrantsByUserId } from '@/domains/user-roles/user-roles.repository';
import { getUserByEmail } from '@/domains/users/users.service';
import env from '@/env';
import { RareCharacterSelector } from '@/lib/greek-room-checks';
import { auth } from '@/lib/auth';
import { PERMISSIONS } from '@/lib/permissions';
import { err, ErrorCode, ErrorMessages, ok } from '@/lib/types';
import { server } from '@/server/server';

import { callRepeatedWords } from './ai-tools.service';

import '@/domains/ai-tools/ai-tools.route';

// ─── Module mocks ─────────────────────────────────────────────────────────────

vi.mock('@/lib/auth', () => ({
  auth: {
    api: { getSession: vi.fn() },
    handler: vi.fn(),
  },
}));

vi.mock('@/db', () => {
  const chain = {
    from: vi.fn().mockReturnThis(),
    innerJoin: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([]),
  };
  return {
    db: { select: vi.fn().mockReturnValue(chain), insert: vi.fn(), update: vi.fn() },
  };
});

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

vi.mock('@/domains/users/users.service', () => ({
  getUserByEmail: vi.fn(),
}));

vi.mock('@/domains/user-roles/user-roles.repository', () => ({
  findGrantsByUserId: vi.fn(),
}));

vi.mock('@/domains/projects/projects.service', () => ({
  getProjectById: vi.fn(),
  getProjectIdByUnitId: vi.fn(),
}));

vi.mock('@/domains/projects/users/project-users.service', () => ({
  resolveIsProjectMember: vi.fn(),
}));

vi.mock('@/domains/languages/languages.service', () => ({ getLanguageById: vi.fn() }));

vi.mock('./ai-tools.service', () => ({
  callRepeatedWords: vi.fn(),
}));

// ─── Fixtures ─────────────────────────────────────────────────────────────────

// Deliberately a NON-identity mapping (unit 8 → project 4). The original suite
// used `project_id: 1`, the one id where a project_units.id happens to equal its
// projects.id, which is exactly how the #420 mix-up went unnoticed.
const PROJECT_UNIT_ID = 8;
const PROJECT_ID = 4;

const VALID_BODY = {
  lang_code: 'eng',
  lang_name: 'English',
  project_unit_id: PROJECT_UNIT_ID,
  verses: [{ snt_id: 'GEN 1:1', text: 'In in the beginning' }],
};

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

const APP_USER = {
  id: 1,
  email: 'translator@example.com',
  role: 5,
  roleName: 'translator',
  organization: 1,
  status: 'verified' as const,
};

function buildEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    job_id: '11111111-1111-1111-1111-111111111111',
    tool: 'greek_room.repeated_words',
    status: 'completed',
    result: {
      lang_code: 'eng',
      provider: 'GreekRoom',
      check: 'RepeatedWords',
      findings: [],
      summary: { total_findings: 0, legitimate_count: 0, verse_count: 1 },
    },
    error: null,
    created_at: '2026-06-02T00:00:00.000Z',
    completed_at: '2026-06-02T00:00:01.000Z',
    ...overrides,
  };
}

/** Authenticate as APP_USER with the given permission grant. */
function asAuthenticatedUser(granted: boolean, isMember = true, projectOk = true) {
  (auth.api.getSession as any).mockResolvedValue({
    session: { id: 's1', updatedAt: new Date(), expiresAt: new Date(Date.now() + 1e9) },
    user: { email: APP_USER.email },
  });
  (getUserByEmail as any).mockResolvedValue({ ok: true, data: APP_USER });
  (findGrantsByUserId as any).mockResolvedValue({
    ok: true,
    data: granted
      ? [
          {
            orgId: 1,
            projectId: 1,
            permissions: new Set([PERMISSIONS.AI_TOOLS_USE, PERMISSIONS.PROJECT_VIEW]),
          },
        ]
      : [],
  });

  const getProjectIdByUnitId = vi.mocked(projectsService.getProjectIdByUnitId);
  const getProjectById = vi.mocked(projectsService.getProjectById);
  const resolveIsProjectMember = vi.mocked(projectUsersService.resolveIsProjectMember);

  getProjectIdByUnitId.mockImplementation(async (projectUnitId) =>
    projectUnitId === PROJECT_UNIT_ID
      ? { ok: true, data: { projectId: PROJECT_ID } }
      : {
          ok: false,
          error: { code: ErrorCode.PROJECT_UNIT_NOT_FOUND, message: 'Project unit not found' },
        }
  );

  if (projectOk) {
    getProjectById.mockImplementation(async (id) =>
      id === PROJECT_ID
        ? { ok: true, data: PROJECT }
        : { ok: false, error: { code: ErrorCode.PROJECT_NOT_FOUND, message: 'Project not found' } }
    );
  } else {
    getProjectById.mockResolvedValue({
      ok: false,
      error: { code: ErrorCode.PROJECT_NOT_FOUND, message: 'Project not found' },
    });
  }

  resolveIsProjectMember.mockResolvedValue(isMember);
}

function postRepeatedWords(body: unknown, headers: Record<string, string> = {}) {
  return server.request('/ai/tools/greek-room/repeated-words', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /ai/tools/greek-room/repeated-words', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 when the caller is not authenticated', async () => {
    (auth.api.getSession as any).mockResolvedValue(null);

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(401);
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 403 when the caller lacks AI_TOOLS_USE', async () => {
    asAuthenticatedUser(false);

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(403);
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 404 when the caller cannot access the requested project', async () => {
    asAuthenticatedUser(true, false, false);

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(404);
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('authorizes against the project that owns the unit, not the raw project_unit_id', async () => {
    asAuthenticatedUser(true);
    vi.mocked(callRepeatedWords).mockResolvedValue({ ok: true, data: buildEnvelope() as never });

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(200);
    expect(projectsService.getProjectIdByUnitId).toHaveBeenCalledWith(PROJECT_UNIT_ID);
    expect(projectsService.getProjectById).toHaveBeenCalledWith(PROJECT_ID);
    expect(projectsService.getProjectById).not.toHaveBeenCalledWith(PROJECT_UNIT_ID);
    expect(projectUsersService.resolveIsProjectMember).toHaveBeenCalledWith(
      PROJECT_ID,
      APP_USER.id
    );
  });

  it('returns 404 when the project unit does not exist', async () => {
    asAuthenticatedUser(true);

    const res = await postRepeatedWords({ ...VALID_BODY, project_unit_id: 999 });

    expect(res.status).toBe(404);
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 500 when looking up the project unit fails with a database error', async () => {
    asAuthenticatedUser(true);
    vi.mocked(projectsService.getProjectIdByUnitId).mockResolvedValue(
      err(ErrorCode.INTERNAL_ERROR)
    );

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: ErrorMessages[ErrorCode.INTERNAL_ERROR] });
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 500 when looking up the project fails with a database error', async () => {
    asAuthenticatedUser(true);
    vi.mocked(projectsService.getProjectById).mockResolvedValue(err(ErrorCode.INTERNAL_ERROR));

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ message: ErrorMessages[ErrorCode.INTERNAL_ERROR] });
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 404 when the caller is not a member of the resolved project', async () => {
    asAuthenticatedUser(true, false);
    // Grants are scoped to project 1, so only membership could admit the
    // caller to project 4; with no membership the policy must deny.

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(404);
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 400 when project_unit_id is missing or invalid', async () => {
    asAuthenticatedUser(true);
    for (const project_unit_id of [undefined, 'abc', 0, -1, 1.5, 2147483648]) {
      const body = { ...VALID_BODY, project_unit_id };
      const res = await postRepeatedWords(body);

      expect(res.status).toBe(400);
      expect(callRepeatedWords).not.toHaveBeenCalled();
    }
  });

  it('returns 400 when the body is invalid (empty verses)', async () => {
    asAuthenticatedUser(true);

    const res = await postRepeatedWords({ ...VALID_BODY, verses: [] });

    expect([400, 422]).toContain(res.status);
    expect(callRepeatedWords).not.toHaveBeenCalled();
  });

  it('returns 200 and passes the envelope through verbatim for a completed result', async () => {
    asAuthenticatedUser(true);
    const envelope = buildEnvelope();
    (callRepeatedWords as any).mockResolvedValue({ ok: true, data: envelope });

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(envelope);
  });

  it('returns 202 for a queued envelope', async () => {
    asAuthenticatedUser(true);
    const envelope = buildEnvelope({ status: 'queued', result: null, completed_at: null });
    (callRepeatedWords as any).mockResolvedValue({ ok: true, data: envelope });

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(202);
    const json = await res.json();
    expect(json.status).toBe('queued');
  });

  it('returns 502 with the standard error shape when the tool execution failed', async () => {
    asAuthenticatedUser(true);
    (callRepeatedWords as any).mockResolvedValue({
      ok: false,
      error: { code: ErrorCode.AI_TOOL_EXECUTION_FAILED, message: 'tool execution failed' },
    });

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.code).toBe(ErrorCode.AI_TOOL_EXECUTION_FAILED);
    expect(json.error).toBe('tool execution failed');
  });

  it('returns 502 when the upstream transport failed', async () => {
    asAuthenticatedUser(true);
    (callRepeatedWords as any).mockResolvedValue({
      ok: false,
      error: { code: ErrorCode.AI_SERVICE_UNAVAILABLE, message: 'fluent-ai unreachable' },
    });

    const res = await postRepeatedWords(VALID_BODY);

    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.code).toBe(ErrorCode.AI_SERVICE_UNAVAILABLE);
  });

  it('hands the service the validated body and the resolved project', async () => {
    asAuthenticatedUser(true);
    vi.mocked(callRepeatedWords).mockResolvedValue({ ok: true, data: buildEnvelope() as never });

    await postRepeatedWords(VALID_BODY);

    expect(callRepeatedWords).toHaveBeenCalledOnce();
    expect(callRepeatedWords).toHaveBeenCalledWith(
      VALID_BODY,
      expect.objectContaining({ id: PROJECT_ID, name: 'Test Project' })
    );
  });
});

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
    ...buildEnvelope(),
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
    asAuthenticatedUser(true);
    vi.mocked(findGrantsByUserId).mockResolvedValue(ok([PROJECT_GRANT]));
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
    expect(getLanguageById).toHaveBeenCalledWith(PROJECT.targetLanguageId);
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
    { verses: [{ snt_id: 'JHN 1:1', text: '\ud800' }] },
    { verses: [{ snt_id: 'JHN 1:1', text: 'draft', metadata: {} }] },
  ])('rejects invalid input %j before calling Fluent AI', async (overrides) => {
    const response = await postChecks({ ...VALID_CHECKS, ...overrides });

    expect(response.status).toBe(400);
    expect(getLanguageById).not.toHaveBeenCalled();
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);
    expect((await postChecks()).status).toBe(401);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('requires scoped AI tools permission even for a project member with read access', async () => {
    vi.mocked(findGrantsByUserId).mockResolvedValue(
      ok([
        { ...PROJECT_GRANT, permissions: new Set([PERMISSIONS.PROJECT_VIEW]) },
        { ...PROJECT_GRANT, projectId: PROJECT_UNIT_ID },
        { ...PROJECT_GRANT, orgId: PROJECT.organization + 1, projectId: null },
      ])
    );

    expect((await postChecks()).status).toBe(403);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('requires project membership even when the grant permits reading and using AI tools', async () => {
    vi.mocked(projectUsersService.resolveIsProjectMember).mockResolvedValue(false);

    expect((await postChecks()).status).toBe(403);
    expect(fetchUpstream).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown unit or an unreadable project', async () => {
    expect((await postChecks({ ...VALID_CHECKS, project_unit_id: 999 })).status).toBe(404);
    asAuthenticatedUser(true, false);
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
