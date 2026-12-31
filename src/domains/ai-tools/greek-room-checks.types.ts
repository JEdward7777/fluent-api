import type { JSONValue } from 'hono/utils/types';

import { z } from '@hono/zod-openapi';

import { MAX_POSTGRES_INT } from '@/lib/constants';
import {
  checkListSchema,
  CheckScopeSchema,
  CheckSelectorSchema,
  CheckSeveritySchema,
} from '@/lib/greek-room-checks';

const unicodeString = z
  .string()
  .refine((value) => value.isWellFormed(), 'Text must contain valid Unicode');

export const checkVerseSchema = z
  .object({
    snt_id: unicodeString.refine(
      (value) =>
        value.length > 0 &&
        value.trim() === value &&
        ![...value].some((character) => {
          const codePoint = character.codePointAt(0)!;
          return codePoint < 32 || (codePoint >= 127 && codePoint < 160);
        }),
      'Verse IDs must be nonempty and have no surrounding whitespace or controls'
    ),
    text: unicodeString,
  })
  .strict();

export const PassageChecksRequestSchema = z
  .object({
    scope: z.literal('passage'),
    project_unit_id: z.number().int().positive().max(MAX_POSTGRES_INT),
    checks: checkListSchema('passage').refine(
      (checks) => checks.length > 0,
      'Select at least one passage check'
    ),
    verses: z
      .array(checkVerseSchema)
      .min(1)
      .refine(
        (verses) => new Set(verses.map((verse) => verse.snt_id)).size === verses.length,
        'Verse IDs must be unique'
      ),
  })
  .strict();

export interface GreekRoomChecksBatch {
  scope: z.infer<typeof CheckScopeSchema>;
  checks: z.infer<typeof CheckSelectorSchema>[];
  verses: z.infer<typeof checkVerseSchema>[];
}

const nonempty = z.string().min(1);
const offset = z.number().int().nonnegative();
const spanSchema = z.array(z.tuple([offset, offset]));

export const checkFindingSchema = z
  .object({
    selector: CheckSelectorSchema,
    check: nonempty,
    snt_id: nonempty,
    orig: nonempty,
    span: spanSchema.min(1),
    severity: CheckSeveritySchema,
    action_menu: z.array(
      z
        .object({ substitute: z.string(), confidence: CheckSeveritySchema })
        .catchall(z.custom<JSONValue>())
    ),
    scripts: z.array(nonempty).nullish(),
    minority_script: nonempty.nullish(),
    minority_script_span: spanSchema.nullish(),
    repeated_word: nonempty.nullish(),
    legitimate: z.boolean().nullish(),
    metadata: z.record(z.custom<JSONValue>()),
  })
  .catchall(z.custom<JSONValue>());

const GreekRoomChecksResultSchema = z
  .object({
    lang_code: z.string(),
    scope: CheckScopeSchema,
    findings: z.array(checkFindingSchema),
    errors: z.array(
      z
        .object({
          provider: z.enum(['owl', 'wildebeest']),
          checks: z.array(CheckSelectorSchema),
          code: z.enum(['provider_failed', 'invalid_provider_response']),
          message: z.string(),
        })
        .catchall(z.custom<JSONValue>())
    ),
    version: z
      .object({
        greek_room: nonempty,
        greek_room_format: z.literal('0.0.4'),
        greek_room_wildebeest: nonempty.nullish(),
      })
      .catchall(z.custom<JSONValue>()),
    insufficient_text: z.boolean(),
  })
  .catchall(z.custom<JSONValue>());

const checksEnvelopeSchema = z
  .object({
    job_id: z.string(),
    tool: z.literal('greek_room.checks'),
    created_at: z.string().datetime({ offset: true }),
    completed_at: z.string().datetime({ offset: true }),
  })
  .catchall(z.custom<JSONValue>());

export const GreekRoomChecksResponseSchema = z.discriminatedUnion('status', [
  checksEnvelopeSchema.extend({
    status: z.literal('completed'),
    result: GreekRoomChecksResultSchema,
    error: z.null(),
  }),
  checksEnvelopeSchema.extend({
    status: z.literal('failed'),
    result: z.null(),
    error: z
      .object({
        code: z.string(),
        message: z.string(),
        details: z.record(z.custom<JSONValue>()).nullish(),
      })
      .catchall(z.custom<JSONValue>()),
  }),
]);

export type GreekRoomChecksResponse = z.infer<typeof GreekRoomChecksResponseSchema>;
