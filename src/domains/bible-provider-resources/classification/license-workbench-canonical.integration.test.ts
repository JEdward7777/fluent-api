import { afterAll, describe, expect, it, vi } from 'vitest';

import { canonicalBibles, canonicalResources } from '@/db/canonical-schema';
import { contractCatalogFixture } from '@/db/testing/contract-catalog-fixture';
import { createTestSchema } from '@/db/testing/create-catalogue-schema';
import * as schema from '@/db/testing/expanded-catalog-schema';

import { createLicenseDatabaseAdapter } from './license-classifications.service';
import { makeCommandFixture } from './license-command.test-fixtures';
import { licenseDatabaseProjection } from './license-database-projection';
import { licenseReviewRowId } from './license-workbench-review';
import { LicenseWorkflow } from './license-workflow';

const { client, database } = await vi.hoisted(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const client = new PGlite();
  return { client, database: drizzle(client) };
});
vi.mock('@/db', () => ({ db: database }));
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
afterAll(() => client.close());

async function resetCatalog(contracted: boolean) {
  await client.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await createTestSchema(client, {
    languages: schema.languages,
    bibles: schema.bibles,
    bible_provider_resources: schema.bible_provider_resources,
    license_classifications: schema.license_classifications,
    scriptDirectionEnum: schema.scriptDirectionEnum,
    bibleProviderEnum: schema.bibleProviderEnum,
    resourceProviderEnum: schema.resourceProviderEnum,
    ttsLicenseStatusEnum: schema.ttsLicenseStatusEnum,
  });
  if (contracted) await contractCatalogFixture(client);
}

for (const contracted of [false, true])
  describe(contracted ? 'contracted physical catalog' : 'expanded physical catalog', () => {
    it('loads linked text notices and saves only the reviewed policy row through the workbench', async () => {
      await resetCatalog(contracted);
      const f = await makeCommandFixture();
      const adapter = createLicenseDatabaseAdapter();
      const instant = '2026-11-19T12:00:00.000Z';
      const workflow = new LicenseWorkflow(
        { ...f.options, destination: 'database' },
        { ...f.dependencies, destinationDatabase: async () => adapter, now: () => instant }
      );
      try {
        const [, row] = f.artifact.classifications;
        const [language] = await database
          .insert(schema.languages)
          .values({ langName: 'Workbench English', langCodeIso6393: 'eng' })
          .returning();
        const [text, recording, noNotice] = await database
          .insert(canonicalResources)
          .values([
            { provider: 'dbl', externalId: 'shared-id', textLicenseNotice: row.exampleNotice },
            { provider: 'aquifer', externalId: 'shared-id', textLicenseNotice: 'Recording only' },
            { provider: 'youversion', externalId: 'no-notice' },
          ])
          .returning();
        await database.insert(canonicalBibles).values([
          {
            languageId: language.id,
            name: 'Text Bible',
            abbreviation: 'TXT',
            textResourceId: text.id,
            audioResourceId: recording.id,
          },
          {
            languageId: language.id,
            name: 'No notice',
            abbreviation: 'NONE',
            textResourceId: noNotice.id,
          },
        ]);
        await adapter.apply(f.artifact, true);
        const before = await adapter.load();
        expect(before.context.resources).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              provider: 'dbl',
              externalId: 'shared-id',
              rawNotice: row.exampleNotice,
            }),
            expect.objectContaining({
              provider: 'youversion',
              externalId: 'no-notice',
              rawNotice: null,
            }),
          ])
        );
        expect(before.context.resources).toHaveLength(2);

        await workflow.inspect(1);
        expect(
          workflow.mutateDraft(
            {
              kind: 'patch',
              touched: true,
              reviewComment: 'Reviewed canonical text notice',
              status: 'forbidden',
              id: licenseReviewRowId(row.normalizedText),
              epoch: workflow.reviewDrafts.epoch,
              mutationId: crypto.randomUUID(),
              contentRevision: workflow.status.contentRevision,
            },
            true
          ).conflict
        ).toBe(false);
        const revision = {
          configurationRevision: 1,
          contentRevision: workflow.status.contentRevision,
        };
        const preview = await workflow.preview(1, revision.contentRevision, 'Catalog reviewer');
        const planned = preview.plan.databaseArtifact!;
        const reviewed = planned.classifications;
        expect(preview.plan.replace).toBe(false);
        expect(reviewed).toHaveLength(1);
        expect(reviewed[0]).toMatchObject({
          normalizedText: row.normalizedText,
          reviewState: 'human_reviewed',
          reviewedBy: 'Catalog reviewer',
          decisionAt: instant,
          humanReviewedAt: instant,
          reviewComment: 'Reviewed canonical text notice',
        });
        expect(await adapter.load()).toEqual(before);
        await workflow.save({
          ...revision,
          operationId: 'canonical-review',
          previewToken: preview.token,
          agreeToReplace: false,
        });
        const after = await adapter.load();
        expect(after.context).toEqual(before.context);
        expect(
          after.classifications.filter(
            ({ normalizedText }) => normalizedText !== row.normalizedText
          )
        ).toEqual(
          before.classifications.filter(
            ({ normalizedText }) => normalizedText !== row.normalizedText
          )
        );
        const saved = after.classifications.find(
          ({ normalizedText }) => normalizedText === row.normalizedText
        );
        expect(saved).toMatchObject({
          status: 'forbidden',
          reviewState: 'human_reviewed',
          reviewedBy: 'Catalog reviewer',
          decisionAt: instant,
          humanReviewedAt: instant,
        });
        const projected = licenseDatabaseProjection(planned)[0].rationale;
        expect(saved?.evidence).toEqual(projected.evidence);
        expect(saved?.storedRationale).toEqual(projected);
      } finally {
        await workflow.close();
        await f.cleanup();
      }
    }, 30_000);
  });
