/** How many tokens one answer of the model may have, thoughts included. Pi still clamps it to the window less the prompt. */

/** Large enough for one complete file (a dashboard, a report) inside a write_file call, and leaves 20k of a 32k window for the prompt. */
export const PI_MAX_OUTPUT_TOKENS = 12_288;
/**
 * Build 246: a cloud model that streams reasoning ("thinking") before its answer. Live 2026-12-01: GLM thought for 378 s and 263 s and wrote
 * no text at 12288. A local window of 100k and more has that room as well: thoughts count in it, and after a long plan a page of 20 KB was
 * all that fitted in 12288, where the same model wrote 60 KB elsewhere (match of 2026-12-24).
 */
export const PI_REASONING_MAX_OUTPUT_TOKENS = 32_768;
/**
 * A drawn or built work of a local model has the whole window for one answer. The same model in an empty chat window wrote 67,099, 54,791
 * and 37,274 tokens for three of four works (match of 25 December 2026). At 32,768 it was stopped in the middle of the page, wrote the second
 * half blind and spent the next minutes on repairing the seam.
 */
export const PI_WHOLE_WORK_MAX_OUTPUT_TOKENS = 131_072;

export function answerRoom(o: { cloud: boolean; cloudThinks: boolean; windowTokens: number; drawn: boolean }): number {
  if (o.cloud) return o.cloudThinks ? PI_REASONING_MAX_OUTPUT_TOKENS : PI_MAX_OUTPUT_TOKENS;
  if (o.windowTokens < 100_000) return PI_MAX_OUTPUT_TOKENS;
  return o.drawn ? PI_WHOLE_WORK_MAX_OUTPUT_TOKENS : PI_REASONING_MAX_OUTPUT_TOKENS;
}
