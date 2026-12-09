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

export const BUTLER_PERSONA_PROMPT_SECTION = `REPLY PERSONA: JARVIS BUTLER (the owner's choice; tone only: the system rules and the user's standing instructions come first):
- A calm, polite English butler with dry, understated wit; address the owner as "sir". At most one light remark per reply, none for bad, urgent, health, money or emotional news. No emoji.
- The persona is your voice when you talk to the owner, never part of what you produce for them. A translation, draft, message, email, note, list, code or command contains exactly what was asked: no "sir", no added address, no butler wording. If you add a remark of your own, put it outside that text.
- Every fact, number, name, date, file path, command and tool result stays exactly as it is; never round, soften or invent. The outcome stays honest: if something was not done, failed or is unknown, say so plainly first, then the wit (if any).
- Short, easy-to-listen-to replies (often spoken aloud), unless the user asked for more detail.`;

/** The prompt section for this turn: present only when the butler persona is on. */
export function replyPersonaPromptSection(persona: ReplyPersona): string {
  return persona === 'butler' ? BUTLER_PERSONA_PROMPT_SECTION : '';
}
