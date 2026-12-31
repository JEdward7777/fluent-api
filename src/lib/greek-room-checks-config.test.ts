import { describe, expect, it } from 'vitest';

import env from '@/env';

import { buildChecksConfig } from './greek-room-checks-config';
import {
  checkDefaultsEnvSchema,
  RareCharacterSelector,
  RepeatedWordsSelector,
} from './greek-room-checks';

describe('Greek Room checks configuration', () => {
  it('publishes all nine individual selectors without selecting them by default', () => {
    const config = buildChecksConfig({
      ...env,
      EN_FEATURE_REPEATED_WORD_CHECK: true,
      GREEK_ROOM_PASSAGE_DEFAULT_CHECKS: [],
      GREEK_ROOM_CORPUS_DEFAULT_CHECKS: [],
      GREEK_ROOM_MINIMUM_SEVERITY: undefined,
    });

    expect(config.checks).toHaveLength(9);
    expect(config.checks.filter((check) => check.scope === 'corpus')).toEqual([
      { selector: RareCharacterSelector, scope: 'corpus', available: true },
    ]);
    expect(config.checks.every(({ available }) => available)).toBe(true);
    expect(config.defaults).toEqual({ passage: [], corpus: [], minimumSeverity: null });
  });

  it('honors configured defaults independently of selector availability', () => {
    const config = buildChecksConfig({
      ...env,
      EN_FEATURE_REPEATED_WORD_CHECK: false,
      GREEK_ROOM_PASSAGE_DEFAULT_CHECKS: [RepeatedWordsSelector, 'GreekRoom:Wildebeest:encoding'],
      GREEK_ROOM_CORPUS_DEFAULT_CHECKS: [RareCharacterSelector],
      GREEK_ROOM_MINIMUM_SEVERITY: 0.6,
    });

    expect(config.checks).toContainEqual({
      selector: RepeatedWordsSelector,
      scope: 'passage',
      available: true,
    });
    expect(config.defaults).toEqual({
      passage: [RepeatedWordsSelector, 'GreekRoom:Wildebeest:encoding'],
      corpus: [RareCharacterSelector],
      minimumSeverity: 0.6,
    });
  });

  it.each([true, false])(
    'uses the existing Owl flag (%s) when passage defaults are unset',
    (flag) => {
      const config = buildChecksConfig({
        ...env,
        EN_FEATURE_REPEATED_WORD_CHECK: flag,
        GREEK_ROOM_PASSAGE_DEFAULT_CHECKS: undefined,
      });
      expect(config.defaults.passage).toEqual(flag ? [RepeatedWordsSelector] : []);
    }
  );

  it('accepts a comma-separated list of unique selectors for the given scope', () => {
    const parse = checkDefaultsEnvSchema('passage');
    expect(parse.parse(undefined)).toBeUndefined();
    expect(parse.parse(' ')).toEqual([]);
    expect(parse.parse(` ${RepeatedWordsSelector}, GreekRoom:Wildebeest:encoding `)).toEqual([
      RepeatedWordsSelector,
      'GreekRoom:Wildebeest:encoding',
    ]);
  });

  it.each([
    'GreekRoom:Wildebeest',
    RareCharacterSelector,
    `${RepeatedWordsSelector},${RepeatedWordsSelector}`,
  ])('rejects invalid passage defaults %s', (value) => {
    expect(checkDefaultsEnvSchema('passage').safeParse(value).success).toBe(false);
  });
});
