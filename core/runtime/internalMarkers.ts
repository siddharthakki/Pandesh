/**
 * Build 309: Pandesh's own execution metadata never reaches the person.
 *
 * The turn-state block (turnState.ts) is metadata Core puts in front of the user's message. Master suite v2
 * (2026-12-08, Gemma via Pandesh, MS-21-07) showed the model repeating its closing marker "[End of Pandesh state. The
 * user's message follows.]" inside replies. The exact marker strings Core itself writes are removed from an assistant
 * reply before it is stored; nothing else in the reply is changed.
 */
import { TURN_STATE_CLOSE, TURN_STATE_OPEN } from './turnState';

/** The reply without Core's own turn-state markers; the same string when there are none. */
export function stripInternalMarkers(text: string): string {
  const source = String(text ?? '');
  if (!source.includes(TURN_STATE_OPEN) && !source.includes(TURN_STATE_CLOSE)) return source;
  return source.split(TURN_STATE_OPEN).join('').split(TURN_STATE_CLOSE).join('').replace(/\n{3,}/g, '\n\n').trim();
}
