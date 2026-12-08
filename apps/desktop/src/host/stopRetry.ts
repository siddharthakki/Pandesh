import { CoreApiError } from '../../../../src/core-client/CoreClient';

/** Waits between attempts: about 23.5 s in all, 7 tries. Core event-loop stalls of 2-10 s are common (production log). */
export const STOP_RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 8000];

/** True when Core answered (an HTTP error is an answer: retrying cannot change it). Anything else never reached Core. */
export function coreAnswered(error: unknown): boolean {
  return error instanceof CoreApiError;
}

/**
 * Calls Core until it answers. A Stop that gives up on one failed request is a Stop that did not happen: on scratch, one press
 * landed in a 5.7 s Core stall, the request failed with "fetch failed", and nothing stopped (S59, 2026-12-08). Transport failures
 * are retried on a fixed, bounded schedule; an answer from Core (success or an HTTP error) ends it at once. If Core never answers,
 * the error says so plainly, so the person is not left believing everything stopped.
 */
export async function callUntilCoreAnswers<T>(
  call: () => Promise<T>,
  options: { delaysMs?: number[]; sleep?: (ms: number) => Promise<void>; what?: string; onRetry?: (attempt: number, error: unknown) => void } = {},
): Promise<T> {
  const delays = options.delaysMs ?? STOP_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (coreAnswered(error)) throw error;
      last = error;
      if (attempt === delays.length) break;
      options.onRetry?.(attempt + 1, error);
      await sleep(delays[attempt]!);
    }
  }
  const total = Math.round(delays.reduce((a, b) => a + b, 0) / 1000);
  const reason = last instanceof Error ? last.message : String(last);
  throw new Error(`${options.what ?? 'The request'} could not reach Pandesh Core (tried ${delays.length + 1} times over about ${total} s): ${reason}. Nothing may have stopped. Press it again, or quit Pandesh.`);
}
