import { z } from '@hono/zod-openapi';

import env from '@/env';

import { buildFeatures } from './features';
import {
  CheckScopeSchema,
  ChecksCatalog,
  CheckSelectorSchema,
  CheckSeveritySchema,
  RepeatedWordsSelector,
} from './greek-room-checks';

export const ChecksConfigSchema = z.object({
  checks: z.array(
    z.object({
      selector: CheckSelectorSchema,
      scope: CheckScopeSchema,
      available: z.boolean(),
    })
  ),
  defaults: z.object({
    passage: z.array(CheckSelectorSchema),
    corpus: z.array(CheckSelectorSchema),
    minimumSeverity: CheckSeveritySchema.nullable(),
  }),
});

export function buildChecksConfig(config = env): z.infer<typeof ChecksConfigSchema> {
  const { repeatedWordCheck } = buildFeatures(config);

  return {
    checks: CheckSelectorSchema.options.map((selector) => ({
      selector,
      ...ChecksCatalog[selector],
    })),
    defaults: {
      passage:
        config.GREEK_ROOM_PASSAGE_DEFAULT_CHECKS ??
        (repeatedWordCheck ? [RepeatedWordsSelector] : []),
      corpus: config.GREEK_ROOM_CORPUS_DEFAULT_CHECKS ?? [],
      minimumSeverity: config.GREEK_ROOM_MINIMUM_SEVERITY ?? null,
    },
  };
}
