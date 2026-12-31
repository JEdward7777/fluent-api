import { z } from '@hono/zod-openapi';

export const RepeatedWordsSelector = 'GreekRoom:Owl:RepeatedWords';
export const RareCharacterSelector = 'GreekRoom:Wildebeest:character:rare';

export const CheckSelectorSchema = z.enum([
  RepeatedWordsSelector,
  'GreekRoom:Wildebeest:encoding',
  'GreekRoom:Wildebeest:character:suspicious',
  'GreekRoom:Wildebeest:script',
  'GreekRoom:Wildebeest:punctuation:space',
  'GreekRoom:Wildebeest:punctuation:unexpected',
  'GreekRoom:Wildebeest:punctuation:cluster',
  'GreekRoom:Wildebeest:punctuation:unpaired-delimiter',
  RareCharacterSelector,
]);

export const CheckScopeSchema = z.enum(['passage', 'corpus']);
type CheckScope = z.infer<typeof CheckScopeSchema>;
type CheckSelector = z.infer<typeof CheckSelectorSchema>;

export function scopeForCheck(selector: CheckSelector): CheckScope {
  return selector === RareCharacterSelector ? 'corpus' : 'passage';
}

export function checkListSchema(scope: CheckScope) {
  return z
    .array(CheckSelectorSchema)
    .refine((checks) => new Set(checks).size === checks.length, 'Check selectors must be unique')
    .refine(
      (checks) => checks.every((selector) => scopeForCheck(selector) === scope),
      `Check selectors must match ${scope} scope`
    );
}

export function checkDefaultsEnvSchema(scope: CheckScope) {
  return z
    .string()
    .transform((value) => (value.trim() ? value.split(',').map((item) => item.trim()) : []))
    .pipe(checkListSchema(scope))
    .optional();
}

export const CheckSeveritySchema = z.number().min(0).max(1);
