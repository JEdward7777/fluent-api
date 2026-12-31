import { and, eq, sql } from 'drizzle-orm';

import { db } from '@/db';
import { greek_room_check_ignores as ignores } from '@/db/schema';
import { runInTransaction } from '@/db/transaction';
import { ok } from '@/lib/types';

const scope = (userId: number, projectId: number) =>
  and(eq(ignores.userId, userId), eq(ignores.projectId, projectId));

const snapshotColumns = { revision: ignores.revision, rules: ignores.rules };

export async function readSnapshot(userId: number, projectId: number) {
  const [row] = await db.select(snapshotColumns).from(ignores).where(scope(userId, projectId));
  return row ?? { revision: 0, rules: [] };
}

export function changeSnapshot(
  userId: number,
  projectId: number,
  changeRules: (rules: string[]) => string[]
) {
  return runInTransaction(async (tx) => {
    // The unique key also serializes first writes when no preference row exists yet.
    await tx.insert(ignores).values({ userId, projectId }).onConflictDoNothing();
    const where = scope(userId, projectId);
    const [current] = await tx.select(snapshotColumns).from(ignores).where(where).for('update');
    const [next] = await tx
      .update(ignores)
      .set({ rules: changeRules(current!.rules), revision: sql`${ignores.revision} + 1` })
      .where(where)
      .returning(snapshotColumns);
    return ok(next!);
  });
}
