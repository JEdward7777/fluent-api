import { createRoute, z } from '@hono/zod-openapi';
import * as HttpStatusCodes from 'stoker/http-status-codes';
import { jsonContent } from 'stoker/openapi/helpers';
import { createErrorSchema, createMessageObjectSchema } from 'stoker/openapi/schemas';

import { PERMISSIONS } from '@/lib/permissions';
import { getHttpStatus } from '@/lib/types';
import { authenticateUser, requirePermission } from '@/middlewares/role-auth';
import { server } from '@/server/server';

import { requireAiToolsAccess } from '../ai-tools-auth.middleware';
import { changeIgnores, readIgnores } from './greek-room-check-ignores.service';
import {
  IgnoreChangeSchema,
  IgnoreQuerySchema,
  IgnoreSnapshotSchema,
} from './greek-room-check-ignores.types';

const path = '/ai/tools/greek-room/ignores';
const tags = ['AI Tools - Greek Room Ignores'];
const middleware = [
  authenticateUser,
  requirePermission(PERMISSIONS.AI_TOOLS_USE),
  requireAiToolsAccess({ requireMembershipAndScopedPermission: true }),
];
const responses = {
  [HttpStatusCodes.OK]: jsonContent(IgnoreSnapshotSchema, 'Personal project ignore rules'),
  [HttpStatusCodes.UNAUTHORIZED]: jsonContent(
    createMessageObjectSchema('Unauthorized'),
    'Authentication required'
  ),
  [HttpStatusCodes.FORBIDDEN]: jsonContent(
    createMessageObjectSchema('Forbidden'),
    'Inactive user, missing project membership or missing AI tools permission'
  ),
  [HttpStatusCodes.NOT_FOUND]: jsonContent(
    createMessageObjectSchema('Project not found'),
    'Unknown project unit or project not visible to the caller'
  ),
  [HttpStatusCodes.INTERNAL_SERVER_ERROR]: jsonContent(
    createMessageObjectSchema('Internal Server Error'),
    'Project or ignore rule persistence failed'
  ),
};

const queryRoute = createRoute({
  tags,
  path: `${path}/query`,
  method: 'post',
  middleware,
  request: {
    body: { required: true, ...jsonContent(IgnoreQuerySchema, 'Project unit to read rules for') },
  },
  responses: {
    ...responses,
    [HttpStatusCodes.BAD_REQUEST]: jsonContent(
      z.union([createMessageObjectSchema('Bad Request'), createErrorSchema(IgnoreQuerySchema)]),
      'Invalid project unit ID'
    ),
  },
  summary: 'Read personal Greek Room ignores for a project',
});

server.openapi(queryRoute, async (c) => {
  const snapshot = await readIgnores(c.get('user')!.id, c.get('project')!.id);
  c.header('Cache-Control', 'no-store');
  return c.json(snapshot, HttpStatusCodes.OK);
});

const changeRoute = createRoute({
  tags,
  path,
  method: 'patch',
  middleware,
  request: {
    body: { required: true, ...jsonContent(IgnoreChangeSchema, 'Exact check and text to change') },
  },
  responses: {
    ...responses,
    [HttpStatusCodes.BAD_REQUEST]: jsonContent(
      z.union([createMessageObjectSchema('Bad Request'), createErrorSchema(IgnoreChangeSchema)]),
      'Invalid scope or rule'
    ),
  },
  summary: 'Change a personal Greek Room ignore in a project',
});

server.openapi(changeRoute, async (c) => {
  const result = await changeIgnores(c.get('user')!.id, c.get('project')!.id, c.req.valid('json'));
  if (!result.ok) {
    return c.json({ message: result.error.message }, getHttpStatus(result.error) as never);
  }
  c.header('Cache-Control', 'no-store');
  return c.json(result.data, HttpStatusCodes.OK);
});
