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

interface CheckAvailability {
  scope: CheckScope;
  available: boolean;
}

const passageCheck = { scope: 'passage', available: true } as const;

export const ChecksCatalog: Record<CheckSelector, CheckAvailability> = {
  [RepeatedWordsSelector]: passageCheck,
  'GreekRoom:Wildebeest:encoding': passageCheck,
  'GreekRoom:Wildebeest:character:suspicious': passageCheck,
  'GreekRoom:Wildebeest:script': passageCheck,
  'GreekRoom:Wildebeest:punctuation:space': passageCheck,
  'GreekRoom:Wildebeest:punctuation:unexpected': passageCheck,
  'GreekRoom:Wildebeest:punctuation:cluster': passageCheck,
  'GreekRoom:Wildebeest:punctuation:unpaired-delimiter': passageCheck,
  [RareCharacterSelector]: { scope: 'corpus', available: true },
};

export function checkListSchema(scope: CheckScope) {
  return z
    .array(CheckSelectorSchema)
    .refine((checks) => new Set(checks).size === checks.length, 'Check selectors must be unique')
    .refine(
      (checks) => checks.every((selector) => ChecksCatalog[selector].scope === scope),
      `Check selectors must match ${scope} scope`
    )
    .refine(
      (checks) => checks.every((selector) => ChecksCatalog[selector].available),
      'Selected checks must be available'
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
