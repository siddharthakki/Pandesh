/**
 * The owner-approved local models (reviewer decision C1, Build 236). Initial selection, reroute, fallback and escalation
 * choose only from this list, in this order. A newly installed model never becomes a production candidate by itself: it
 * stays available for controlled evaluation or an explicit manual pick. The owner approves the list by approving a release.
 *
 * One chain for every request kind (2026-11-28 evaluation: Gemma 4 26B-A4B matched Qwen3.8 27B's pass count at about
 * four times the speed, with vision, German and correct tool calls). The retained 27B is the second opinion for a failed
 * attempt (a different family); the 12B is the light fallback for when a GPU-heavy job needs the memory. All three have
 * vision, so image and screenshot turns stay on the list.
 */
// Build 293 (owner, 2026-12-06): unsloth's UD-Q4_K_XL build of the same Gemma 4 26B-A4B QAT replaces the official Ollama tag
// (removed from the PC). Live eval on an isolated Core, 11 everyday scenarios each: unsloth 11/11, official QAT 10/11 pinned
// and 9/11 under Auto; same warm speed; unsloth needs ~1.9 GB less VRAM at 32K context.
export const AUTO_PRIMARY_MODEL = 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL';
export const AUTO_RETAINED_MODEL = 'qwen3.8:27b-mtp-q4_K_M';
export const AUTO_FALLBACK_MODEL = 'gemma4:12b';

export const APPROVED_LOCAL_MODELS: readonly string[] = Object.freeze([AUTO_PRIMARY_MODEL, AUTO_RETAINED_MODEL, AUTO_FALLBACK_MODEL]);

export function isApprovedLocalModel(model: string, approved: readonly string[] = APPROVED_LOCAL_MODELS): boolean {
  return approved.includes(model);
}

/** Position in the approved order (unapproved models last), for sorting candidates. */
export function approvedRank(model: string, approved: readonly string[] = APPROVED_LOCAL_MODELS): number {
  const i = approved.indexOf(model);
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}
