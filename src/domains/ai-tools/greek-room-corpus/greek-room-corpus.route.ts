import { createRoute, z } from '@hono/zod-openapi';
import * as HttpStatusCodes from 'stoker/http-status-codes';
import { jsonContent } from 'stoker/openapi/helpers';
import { createErrorSchema, createMessageObjectSchema } from 'stoker/openapi/schemas';

import { PERMISSIONS } from '@/lib/permissions';
import { authenticateUser, requirePermission } from '@/middlewares/role-auth';
import { server } from '@/server/server';

import { requireAiToolsAccess } from '../ai-tools-auth.middleware';
import { handleCorpus } from './greek-room-corpus.service';
import {
  CorpusRequestSchema,
  CorpusResponseSchema,
  CorpusRetrySchema,
} from './greek-room-corpus.types';

const errorBody = z.object({
  code: z.string(),
  error: z.string(),
  retry: CorpusRetrySchema.optional(),
});
const errorOrMessage = z.union([errorBody, z.object({ message: z.string() })]);

const corpusRoute = createRoute({
  tags: ['AI Tools - Greek Room Corpus'],
  method: 'post',
  path: '/ai/tools/greek-room/corpus',
  middleware: [
    authenticateUser,
    requirePermission(PERMISSIONS.AI_TOOLS_USE),
    requireAiToolsAccess({ requireMembershipAndScopedPermission: true }),
  ] as const,
  request: {
    body: {
      required: true,
      ...jsonContent(CorpusRequestSchema, 'Chapter and selected corpus checks'),
    },
  },
  responses: {
    [HttpStatusCodes.OK]: jsonContent(CorpusResponseSchema, 'Corpus status and chapter findings'),
    [HttpStatusCodes.BAD_REQUEST]: jsonContent(
      z.union([createErrorSchema(CorpusRequestSchema), createMessageObjectSchema('Bad Request')]),
      'Invalid corpus request'
    ),
    [HttpStatusCodes.UNAUTHORIZED]: jsonContent(errorOrMessage, 'Authentication required'),
    [HttpStatusCodes.FORBIDDEN]: jsonContent(errorOrMessage, 'Missing membership or permission'),
    [HttpStatusCodes.NOT_FOUND]: jsonContent(errorOrMessage, 'Project unit or chapter not found'),
    [HttpStatusCodes.INTERNAL_SERVER_ERROR]: jsonContent(errorOrMessage, 'Internal failure'),
    [HttpStatusCodes.BAD_GATEWAY]: jsonContent(errorBody, 'Corpus check failed'),
    [HttpStatusCodes.SERVICE_UNAVAILABLE]: {
      ...jsonContent(errorBody, 'Project or Fluent AI check capacity is occupied'),
      headers: { 'Retry-After': { schema: { type: 'string' } } },
    },
    [HttpStatusCodes.GATEWAY_TIMEOUT]: jsonContent(errorBody, 'Fluent AI check timed out'),
  },
  summary: 'Read or refresh project corpus checks',
});

server.openapi(corpusRoute, async (c) => {
  c.header('Cache-Control', 'no-store');
  const result = await handleCorpus(c.req.valid('json'), c.get('project')!);
  if (!result.ok) {
    const { status, code, message, retryAfter, retry } = result.error;
    if (retryAfter != null) c.header('Retry-After', retryAfter);
    return c.json({ code, error: message, ...(retry ? { retry } : {}) }, status);
  }
  return c.json(result.data, HttpStatusCodes.OK);
});
