import type { IgnoreChange, IgnoreSnapshot } from './greek-room-check-ignores.types';

import * as repo from './greek-room-check-ignores.repository';

type Rule = IgnoreSnapshot['rules'][number];

function decode(rules: string[]): Rule[] {
  // Each rule is encoded individually so exact text survives JSONB's restriction on U+0000.
  return rules.map((rule) => JSON.parse(rule) as Rule);
}

function applyChange(rules: Rule[], change: IgnoreChange): Rule[] {
  const { check, orig, action } = change;
  const matches = (rule: Rule) => rule.check === check && rule.orig === orig;
  const projectRule: Rule = { check, orig, snt_id: null, verdict: 'ignore' };

  if (action === 'ignore_project') {
    return [
      ...rules.filter(
        (rule) => !matches(rule) || (rule.snt_id !== null && rule.verdict === 'ignore')
      ),
      projectRule,
    ];
  }

  if (action === 'stop_ignoring_project') {
    return rules.filter((rule) => !matches(rule) || rule.snt_id !== null);
  }

  const { snt_id } = change;
  const remaining = rules.filter((rule) => !matches(rule) || rule.snt_id !== snt_id);
  if (action === 'ignore_verse') {
    return [...remaining, { check, orig, snt_id, verdict: 'ignore' }];
  }

  if (change.legitimate || remaining.some((rule) => matches(rule) && rule.snt_id === null)) {
    return [...remaining, { check, orig, snt_id, verdict: 'surface' }];
  }

  return remaining;
}

export async function readIgnores(userId: number, projectId: number): Promise<IgnoreSnapshot> {
  const { revision, rules } = await repo.readSnapshot(userId, projectId);
  return { revision, rules: decode(rules) };
}

export async function changeIgnores(userId: number, projectId: number, change: IgnoreChange) {
  const result = await repo.changeSnapshot(userId, projectId, (rules) =>
    applyChange(decode(rules), change).map((rule) => JSON.stringify(rule))
  );
  if (!result.ok) return result;
  return {
    ok: true as const,
    data: { revision: result.data.revision, rules: decode(result.data.rules) },
  };
}
