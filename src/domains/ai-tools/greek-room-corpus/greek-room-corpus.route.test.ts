import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Grant, User } from '@/lib/types';

import { getProjectById, getProjectIdByUnitId } from '@/domains/projects/projects.service';
import { resolveIsProjectMember } from '@/domains/projects/users/project-users.service';
import env from '@/env';
import { RareCharacterSelector } from '@/lib/greek-room-checks';
import { PERMISSIONS } from '@/lib/permissions';
import { ok } from '@/lib/types';
import { authenticate } from '@/middlewares/authenticate';
import { server } from '@/server/server';

import { PROJECT } from './greek-room-corpus.fixtures';
import { handleCorpus } from './greek-room-corpus.service';
import './greek-room-corpus.route';

vi.mock('./greek-room-corpus.service', () => ({ handleCorpus: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: {} }));
vi.mock('@/middlewares/authenticate', () => ({ authenticate: vi.fn() }));
vi.mock('@/domains/projects/projects.service', () => ({
  getProjectById: vi.fn(),
  getProjectIdByUnitId: vi.fn(),
}));
vi.mock('@/domains/projects/users/project-users.service', () => ({
  resolveIsProjectMember: vi.fn(),
}));

const PROJECT_UNIT_ID = 7;
const PROJECT_ID = PROJECT.id;
const PROJECT_GRANT = {
  orgId: PROJECT.organization,
  projectId: PROJECT.id,
  permissions: new Set([PERMISSIONS.AI_TOOLS_USE, PERMISSIONS.PROJECT_VIEW]),
};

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

describe('POST /ai/tools/greek-room/corpus', () => {
  const body = {
    project_unit_id: PROJECT_UNIT_ID,
    chapter_assignment_id: 4,
    checks: [RareCharacterSelector],
    action: 'read',
  };
  const request = (data: unknown = body) =>
    server.request('/ai/tools/greek-room/corpus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: env.FRONTEND_URL },
      body: JSON.stringify(data),
    });

  beforeEach(() => {
    vi.resetAllMocks();
    setUser([PROJECT_GRANT]);
    vi.mocked(getProjectById).mockResolvedValue(ok(PROJECT));
    vi.mocked(getProjectIdByUnitId).mockResolvedValue(ok({ projectId: PROJECT_ID }));
    vi.mocked(resolveIsProjectMember).mockResolvedValue(true);
    vi.mocked(handleCorpus).mockResolvedValue(
      ok({
        published: null,
        preview: null,
        automatic: { pending: false, due_at: null, server_now: '2026-12-31T21:00:00Z' },
      })
    );
  });

  it('resolves the project from the unit and prevents caching authorized chapter results', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(handleCorpus).toHaveBeenCalledWith(body, PROJECT);
  });

  it.each(['read', 'automatic', 'manual'])(
    'requires project membership and scoped grants for %s',
    async (action) => {
      setUser([{ ...PROJECT_GRANT, projectId: PROJECT_ID + 1 }]);
      expect((await request({ ...body, action })).status).toBe(403);
      setUser([PROJECT_GRANT]);
      vi.mocked(resolveIsProjectMember).mockResolvedValue(false);
      expect((await request({ ...body, action })).status).toBe(403);
      expect(handleCorpus).not.toHaveBeenCalled();
    }
  );

  it.each([
    { verses: [{ snt_id: 'JHN 1:1', text: 'Injected draft' }] },
    { checks: ['GreekRoom:Wildebeest:character'] },
    { checks: ['GreekRoom:Wildebeest:character:suspicious'] },
    { chapter_assignment_id: null },
  ])('rejects malformed requests %j before reading or refreshing', async (invalid) => {
    expect((await request({ ...body, ...invalid })).status).toBe(400);
    expect(handleCorpus).not.toHaveBeenCalled();
  });
});
