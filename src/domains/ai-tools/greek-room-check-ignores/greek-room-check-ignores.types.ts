import { z } from '@hono/zod-openapi';

import { MAX_POSTGRES_INT } from '@/lib/constants';
import { RepeatedWordsSelector } from '@/lib/greek-room-checks';

import { checkVerseSchema } from '../greek-room-checks.types';

export const IgnoreQuerySchema = z
  .object({ project_unit_id: z.number().int().positive().max(MAX_POSTGRES_INT) })
  .strict();

const text = z
  .string()
  .min(1)
  .refine((value) => value.isWellFormed(), 'Invalid Unicode');
const target = z.object({
  check: text.refine(
    (value) => value !== RepeatedWordsSelector,
    'Repeated Words uses its existing ignore settings'
  ),
  orig: text,
});
const change = IgnoreQuerySchema.merge(target).strict();

export const IgnoreChangeSchema = z.discriminatedUnion('action', [
  change.extend({ action: z.literal('ignore_project') }),
  change.extend({ action: z.literal('stop_ignoring_project') }),
  change.extend({
    action: z.literal('ignore_verse'),
    snt_id: checkVerseSchema.shape.snt_id,
  }),
  change.extend({
    action: z.literal('undo_verse'),
    snt_id: checkVerseSchema.shape.snt_id,
    legitimate: z.boolean(),
  }),
]);

const rule = target.extend({
  snt_id: checkVerseSchema.shape.snt_id.nullable(),
  verdict: z.enum(['ignore', 'surface']),
});

export const IgnoreSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  rules: z.array(rule),
});

export type IgnoreChange = z.infer<typeof IgnoreChangeSchema>;
export type IgnoreSnapshot = z.infer<typeof IgnoreSnapshotSchema>;
