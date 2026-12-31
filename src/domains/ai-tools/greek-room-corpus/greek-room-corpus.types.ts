import { z } from '@hono/zod-openapi';

import { MAX_POSTGRES_INT } from '@/lib/constants';
import { checkListSchema } from '@/lib/greek-room-checks';

import { checkFindingSchema } from '../greek-room-checks.types';

const databaseId = z.number().int().positive().max(MAX_POSTGRES_INT);
export const CorpusRetrySchema = z
  .object({
    batch_key: z.string().min(1).max(1024),
    completed_at: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type CorpusRetry = z.infer<typeof CorpusRetrySchema>;

export const CorpusRequestSchema = z
  .object({
    project_unit_id: databaseId,
    chapter_assignment_id: databaseId,
    checks: checkListSchema('corpus'),
    action: z.enum(['read', 'automatic', 'manual']),
    retry: CorpusRetrySchema.optional(),
  })
  .strict()
  .refine(({ checks, action }) => action !== 'manual' || checks.length > 0, {
    message: 'Select at least one corpus check for manual refresh',
    path: ['checks'],
  })
  .refine(({ action, retry }) => action === 'manual' || retry === undefined, {
    message: 'Only a manual refresh can carry retry details',
    path: ['retry'],
  });

const chapterData = z.object({
  verses: z.array(
    z.object({
      verse_number: z.number().int(),
      text_hash: z.string().regex(/^[a-f0-9]{64}$/),
    })
  ),
  findings: z.array(
    z.object({
      verse_number: z.number().int(),
      checked_text: z.string(),
      finding: checkFindingSchema,
    })
  ),
});

const chapterResult = chapterData.extend({
  completed_at: z.string().datetime({ offset: true }),
  insufficient_text: z.boolean(),
});

export const CorpusResponseSchema = z.object({
  published: chapterResult.nullable(),
  preview: chapterResult.nullable(),
  automatic: z.object({
    pending: z.boolean(),
    due_at: z.string().datetime({ offset: true }).nullable(),
    server_now: z.string().datetime({ offset: true }),
  }),
});

export type CorpusRequest = z.infer<typeof CorpusRequestSchema>;
export type CorpusResponse = z.infer<typeof CorpusResponseSchema>;
export type CorpusChapterData = z.infer<typeof chapterData>;
