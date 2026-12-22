/**
 * After a turn Core sometimes asks the model once more to carry out what its reply announced. In a measured run (Build 343,
 * 22 Dec 2026) that made files and ran commands nobody had asked for: "I have only one worker" about a plan ended in three
 * executed commands, and a finished shopping note was written to a file and opened, because its last line offered to draft
 * another one. So the push may look things up, but it changes or starts something only when the person asked for that.
 */

const POLITE = String.raw`(?:(?:please|now|then|also|and|just|so|can you|could you|would you|will you|i want you to|i need you to|i'd like you to|let's|bitte)\s+)*`;
const ACT = String.raw`(?:run|start|stop|restart|execute|install|uninstall|send|reply|forward|move|copy|rename|delete|remove|open|launch|close|save|store|export|download|upload|fix|repair|change|update|edit|apply|convert|build|create|make|generate|set\s+up|configure|add|schedule|book|put|clean|organi[sz]e|deploy|commit|push|merge|test|write|rewrite|replace|finish|complete|implement|refactor|erstelle|schreibe?|speichere?|starte?|öffne|lösche?|baue?|ändere?|installiere?)`;
/** An order at the start of the message or of one of its clauses. */
const ORDER = new RegExp(String.raw`(?:^|[.!?;:,\n]\s*|\b(?:and|then|und|dann)\s+)${POLITE}${ACT}\b`, 'i');
const ASSENT = /^\s*(?:yes|yep|yeah|sure|ok(?:ay)?|alright|please\s+do|go\s+(?:ahead|on)|do\s+(?:it|that|this|so|them)|continue|proceed|carry\s+on|ja|klar|gerne|mach|weiter|los)\b/i;

/** The person's own message orders something to be done, or agrees to what was proposed. */
export function ordersOrAgrees(message: string): boolean {
  const text = String(message ?? '').trim();
  return ASSENT.test(text) || ORDER.test(text);
}

const ANNOUNCES = /\b(?:let me|i'll|i will|now i(?:'ll| will)|next,? i(?:'ll| will)|i am going to|i'm going to)\s+(?:now\s+|then\s+|go ahead and\s+)?(?:build|create|write|generate|make|run|verify|open|fix|update|save|put|assemble|render|draft|correct|change|replace|adjust|edit|rewrite|re-?write|apply|finish|complete|add)\b/i;
/** "Tell me the wording and I'll draft that": it waits for the person, so there is nothing to carry out yet. */
const OFFER = /\b(?:if|once|when|as soon as)\s+you\b|\b(?:tell|give|send|show)\s+me\b|\blet me know\b|\bwould you like\b|\bjust say\b|\bsay the word\b|\bshould you\b/i;

/** The last paragraph of a reply says that the model does something next, and does not make it depend on the person. */
export function announcesNextStep(tail: string): boolean {
  if (/\?\s*$/.test(tail)) return false;
  return tail.split(/(?<=[.!?])\s+|\n/).some((sentence) => ANNOUNCES.test(sentence) && !OFFER.test(sentence));
}

export const LOOKUP_ONLY_PUSH = 'Your reply says that you will do something next, and nothing runs after it ends. The person did not ask for anything to be created, changed, run, opened or sent, so do none of that. If looking something up completes the answer, do it now. Then give the complete answer to their message in the chat, without announcing further steps; you may offer one as a question.';
export const NO_FILE_WANTED_PUSH = (files: string) => `File check by Pandesh: your reply says ${files} exists, but it does not, and the person did not ask for a file. Create none. Give the answer to their message in the chat, complete, and without saying that a file was made.`;
export const NOT_ASKED_REFUSAL = 'NOT DONE (refused by Pandesh Core): the person did not ask for this to be created, changed, run, opened or sent. Answer their message in the chat; you may offer this as a question.';
