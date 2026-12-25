/** How many tokens one answer of the model may have, thoughts included. */

/** A cloud model: room for one complete file (a dashboard, a report) inside a write_file call. Providers refuse more than their own limit. */
export const PI_MAX_OUTPUT_TOKENS = 12_288;
/**
 * Build 246: a cloud model that streams reasoning ("thinking") before its answer. Live 2026-12-01: GLM thought for 378 s and 263 s and wrote
 * no text at 12288.
 */
export const PI_REASONING_MAX_OUTPUT_TOKENS = 32_768;

/**
 * A model on this PC has its whole window for one answer; Pi takes off what the prompt needs. The same model in an empty chat window wrote
 * 67,099, 54,791 and 37,274 tokens for three of four works (match of 25 December 2026). At 32,768 it was stopped in the middle of the page,
 * wrote the second half blind and spent the next minutes on repairing the seam.
 */
export function answerRoom(o: { cloud: boolean; cloudThinks: boolean; windowTokens: number }): number {
  if (o.cloud) return o.cloudThinks ? PI_REASONING_MAX_OUTPUT_TOKENS : PI_MAX_OUTPUT_TOKENS;
  return o.windowTokens;
}
