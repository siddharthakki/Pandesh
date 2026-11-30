import { CoreError } from './errors';

/**
 * The authorization boundary. Approving or rejecting a card, and creating or widening a grant, is a person's decision made on a
 * device: the Pandesh app, or the paired phone through it, which reaches Core over the host transport (the server verifies the
 * app's X-Host-Token; `hostVerified` is set from that verified principal, never from anything the caller sends). An API-token
 * client, a script, a model or a tool never decides, whatever client id it sends. Core's own deterministic decisions under an
 * existing grant (Auto, policy vetoes, expiry) do not come through here: they are recorded as Core's, never as a person's.
 * Callers check it before anything else, so a refused attempt changes nothing.
 */
export function assertPersonDecision(hostVerified: boolean | undefined, what: string): void {
  if (hostVerified !== true) {
    throw new CoreError('forbidden', `${what} needs a person in the Pandesh app (or on the paired phone through it). This request did not come from the app, so nothing was changed.`, { reason: 'person_decision_required' });
  }
}

/** Actors the API records for a verified person device (the principal ids of the host and operator transports). */
export function isPersonActor(actor: string | null | undefined): boolean {
  return typeof actor === 'string' && (actor.startsWith('host:') || actor.startsWith('operator:'));
}
