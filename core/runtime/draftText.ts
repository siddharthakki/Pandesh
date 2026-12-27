/**
 * "Write a short message to my team: the meeting moves to Wednesday." What comes back is a text for somebody else. "The meeting was moved" in
 * it is what the person wants to say, not a claim of Pandesh, and must stay as it is.
 */
const WRITE = String.raw`(?:write|draft|compose|word|phrase|rewrite|translate|shorten|schreib(?:e|en)?|verfass(?:e|en)?|formulier(?:e|en)?|entw(?:irf|erfe|erfen)|übersetz(?:e|en)?|kürz(?:e|en)?)`;
const TEXT = String.raw`(?:messages?|e-?mails?|mails?|letters?|notes?|texts?|sms|repl(?:y|ies)|answers?|posts?|captions?|invitations?|invites?|apolog(?:y|ies)|reminders?|announcements?|speech|toast|poem|card|complaints?|cancellations?|thank-?you|nachricht(?:en)?|briefe?|zeilen|antwort(?:en)?|absagen?|zusagen?|einladung(?:en)?|entschuldigung(?:en)?|erinnerung(?:en)?|mahnung(?:en)?|ankündigung(?:en)?|rede|gedicht|karte|beschwerden?|kündigung(?:en)?|beitrag|zettel)`;
const WRITES_A_TEXT = new RegExp(String.raw`(?<!\p{L})${WRITE}(?!\p{L})[^.!?\n]{0,60}?(?<!\p{L})${TEXT}(?!\p{L})`, 'iu');
/** "Schreib dem Kindergarten kurz: ...", "Write my landlord that ...": to somebody, without a word for the kind of text. */
const WRITES_TO = /(?<!\p{L})(?:schreib(?:e|en)?\s+(?:(?:bitte|mal|kurz)\s+)*(?:dem|der|den|meine[mrn]|unsere[mrn]|an\s)|(?:write|text)\s+(?:to\s+)?(?:my|the|our)\s)[^.!?\n]{2,60}?(?::|,?\s+(?:that|dass)\s)/iu;
/** It is to leave the chat, or be entered somewhere: then what the reply says about it is a claim again. */
const MORE_THAN_TEXT = /\b(?:send|schick\w*|sende\w*|abschicken|calendar|kalender|remind\s+me|erinner(?:e|n)?\s+mich|save|speicher\w*|into?\s+(?:my|the)\s+(?:notes?|list|calendar)|(?:meine|die)\s+(?:notizen|einkaufsliste|liste|aufgaben)|to-?do|note\s+to\s+self|auf\s*(?:schreiben|geschrieben)|(?:jeden|every)\s+\w+)\b|\b[\w-]+\.(?:txt|md|docx?|pdf|html?|xlsx?|csv)\b/i;
/** A few words on the text of the message before: "shorter", "actually Thursday", "now in German". */
const ON_IT_MAX = 90;

/** A letter, a message or a translation that goes into a file. Words that must stay exactly as given are not ours to correct. */
export function writesALetter(text: string): boolean {
  const t = String(text ?? '');
  return (WRITES_A_TEXT.test(t) || WRITES_TO.test(t)) && !/\b(?:word for word|verbatim|exactly (?:this|these|as|the)|with this (?:exact )?text|wörtlich|wortwörtlich|genau (?:so|diesen|dieser|den)|unverändert|mit (?:dem|diesem) text)\b/i.test(t);
}

export function draftsAText(text: string, before = ''): boolean {
  const t = String(text ?? '').trim();
  if (!t || MORE_THAN_TEXT.test(t)) return false;
  if (WRITES_A_TEXT.test(t) || WRITES_TO.test(t)) return true;
  return t.length <= ON_IT_MAX && !/\?\s*$/.test(t) && !/\b(?:move|delete|create|add|book|open|rename|install|verschieb\w*|lösch\w*|erstell\w*|buch\w*|öffne\w*)\b/i.test(t) && Boolean(before.trim()) && draftsAText(before);
}
