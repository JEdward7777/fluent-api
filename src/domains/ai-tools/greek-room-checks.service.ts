import * as HttpStatusCodes from 'stoker/http-status-codes';

import type { ProjectWithLanguageNames } from '@/domains/projects/projects.types';
import type { DbTransaction, Result } from '@/lib/types';

import { getLanguageById } from '@/domains/languages/languages.service';
import env from '@/env';
import { buildToolUrl } from '@/lib/services/fluent-ai/fluent-ai.client';
import { ErrorCode, ErrorMessages, ok } from '@/lib/types';

import type { GreekRoomChecksBatch, GreekRoomChecksResponse } from './greek-room-checks.types';

import { GreekRoomChecksResponseSchema } from './greek-room-checks.types';

// Leave time for upstream's worker deadline (5s passage, 20s corpus) and cleanup.
const TIMEOUT_MS = 30_000;

interface ChecksError {
  code: ErrorCode;
  message: string;
  status:
    | typeof HttpStatusCodes.BAD_GATEWAY
    | typeof HttpStatusCodes.SERVICE_UNAVAILABLE
    | typeof HttpStatusCodes.GATEWAY_TIMEOUT
    | typeof HttpStatusCodes.INTERNAL_SERVER_ERROR;
  retryAfter?: string | null;
}

type ChecksFailure = Extract<Result<never, ChecksError>, { ok: false }>;

function unavailable(message: string): ChecksFailure {
  return {
    ok: false,
    error: {
      code: ErrorCode.AI_SERVICE_UNAVAILABLE,
      message,
      status: HttpStatusCodes.BAD_GATEWAY,
    },
  };
}

/** Run either scope with an authorized project. Corpus callers must supply saved verses. */
export async function callGreekRoomChecks(
  batch: GreekRoomChecksBatch,
  project: Pick<
    ProjectWithLanguageNames,
    'id' | 'name' | 'targetLanguageId' | 'targetLanguageName'
  >,
  { requestSignal, tx }: { requestSignal?: AbortSignal; tx?: DbTransaction } = {}
): Promise<Result<GreekRoomChecksResponse, ChecksError>> {
  const language = await getLanguageById(project.targetLanguageId, tx);
  if (!language.ok) {
    return {
      ok: false,
      error: {
        code: ErrorCode.INTERNAL_ERROR,
        message: ErrorMessages.INTERNAL_ERROR,
        status: HttpStatusCodes.INTERNAL_SERVER_ERROR,
      },
    };
  }

  const langCode = language.data.langCodeIso6393?.trim() || '<unknown>';

  const timeoutSignal = AbortSignal.timeout(TIMEOUT_MS);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal;

  try {
    const response = await fetch(buildToolUrl('tools/greek-room/checks'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': env.FLUENT_AI_KEY },
      body: JSON.stringify({
        lang_code: langCode,
        lang_name: project.targetLanguageName,
        project_id: String(project.id),
        project_name: project.name,
        scope: batch.scope,
        checks: batch.checks,
        verses: batch.verses,
      }),
      signal,
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === HttpStatusCodes.SERVICE_UNAVAILABLE) {
        return {
          ok: false,
          error: {
            code: ErrorCode.AI_SERVICE_UNAVAILABLE,
            message: 'Greek Room checks are busy',
            status: HttpStatusCodes.SERVICE_UNAVAILABLE,
            retryAfter: response.headers.get('Retry-After'),
          },
        };
      }
      return unavailable(`Fluent AI returned HTTP ${response.status}`);
    }

    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return unavailable('Malformed Greek Room checks response JSON');
    }
    const envelope = GreekRoomChecksResponseSchema.safeParse(payload);
    if (!envelope.success) return unavailable('Malformed Greek Room checks response envelope');
    return ok(envelope.data);
  } catch {
    if (signal.aborted && signal.reason === timeoutSignal.reason) {
      return {
        ok: false,
        error: {
          code: ErrorCode.AI_SERVICE_UNAVAILABLE,
          message: 'Greek Room checks request timed out',
          status: HttpStatusCodes.GATEWAY_TIMEOUT,
        },
      };
    }
    if (signal.aborted) return unavailable('Greek Room checks request was aborted');
    return unavailable('Fluent AI could not be reached');
  }
}
