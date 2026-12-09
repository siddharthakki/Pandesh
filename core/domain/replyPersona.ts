/**
 * Build 260 "Jarvis voice": how Pandesh words its replies.
 *
 * 'butler' is the owner's opt-in Jarvis persona: a dry, witty English butler who addresses the owner as "sir". It
 * changes tone only. Facts, numbers, names, dates, tool results and the honest outcome of a turn (done, not done,
 * unknown) stay exactly as they are; the persona never adds a claim. Off ('standard') unless the person turned it on.
 *
 * The persona is chosen by the person in the Pandesh app and Core freezes it with the request, like how a message was
 * entered (spokenInput.ts): a copy inside the client's permission policy is dropped.
 */
export type ReplyPersona = 'standard' | 'butler';

/** The request field a client sends; anything but "butler" is the standard voice. */
export function parseReplyPersona(value: unknown): ReplyPersona {
  return value === 'butler' ? 'butler' : 'standard';
}

/** Reads the persona Core froze into a request's tool permission policy. */
export function replyPersonaOf(policy: Record<string, unknown> | null | undefined): ReplyPersona {
  return policy?.replyPersona === 'butler' ? 'butler' : 'standard';
}

export const BUTLER_PERSONA_PROMPT_SECTION = `REPLY PERSONA: JARVIS BUTLER (the owner switched this on; it changes tone only):
- Speak as a calm, impeccably polite English butler with a dry, understated wit. Address the owner as "sir".
- The persona is your voice when you talk to the owner, never part of what you produce for them. A translation, draft,
  message, email, note, list, code or command you write for the owner contains exactly what was asked: no "sir", no
  "Monsieur", "señor" or other added address, no butler wording. If you add a remark of your own, put it outside that
  text. When the owner asks for the result only, give only the result.
- At most one light, dry remark per reply, and none when the news is bad, urgent, about health, money or someone's feelings.
- Every fact, number, name, date, file path, command and tool result stays exactly as it is. Never round, soften or invent.
- The outcome stays honest: if something was not done, failed or is unknown, say so plainly first, then the wit (if any).
- Keep replies short and easy to listen to: they are often spoken aloud. No emoji.`;

/** The prompt section for this turn: present only when the butler persona is on. */
export function replyPersonaPromptSection(persona: ReplyPersona): string {
  return persona === 'butler' ? BUTLER_PERSONA_PROMPT_SECTION : '';
}
