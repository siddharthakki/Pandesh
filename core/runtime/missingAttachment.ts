import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * "How much was the last electricity bill? It is in the attached PDF." with nothing attached: the PDF hangs on a mail. The model was
 * offered no mail tool, asked for a card to read a file called "this document" and then asked the person to attach it (2026-12-23).
 * A document that IS in the conversation always comes first.
 */
const THING = String.raw`(?:pdfs?|files?|documents?|docs?|invoices?|bills?|receipts?|statements?|contracts?|letters?|forms?|tickets?|scans?|images?|photos?|pictures?|spreadsheets?|tables?|word|excel)`;
const THING_DE = String.raw`(?:\w*(?:pdf|datei|dokument|rechnung|beleg|quittung|vertrag|brief|formular|ticket|bild|foto|tabelle|bescheid)\w*)`;
const SPEAKS_OF_ONE = new RegExp([
  String.raw`\b(?:attached|enclosed)\s+(?:(?!to\b)[\w-]+\s+){0,3}?${THING}\b`, String.raw`\b${THING}\s+(?:(?:is|are|that\s+is|which\s+is|i)\s+)?attached\b(?!\s+to\s+(?:the|my)\s+(?:pc|computer|wall|laptop))`,
  String.raw`\b(?:see|in|from|open|read)\s+(?:the\s+)?attach(?:ed|ments?)\b`,
  String.raw`\b(?:angehängte?[nmrs]?|beigefügte?[nmrs]?|anhängende?[nmrs]?)\s+(?:[\wäöüß-]+\s+){0,2}?${THING_DE}`, String.raw`\bim\s+anhang\b|\baus\s+dem\s+anhang\b|\banbei\b`,
].join('|'), 'i');
/** The person's own file on this PC, or a new mail to be sent with something: not a document that came by mail. */
const NAMES_A_PLACE = /(?:[A-Za-z]:[\\/]|\\\\)\S|\b(?:send|forward|schick\w*|sende\w*)\b/i;

export function speaksOfAnAttachment(text: string): boolean {
  const t = String(text ?? '');
  return SPEAKS_OF_ONE.test(t) && !NAMES_A_PLACE.test(t);
}

/** Whether the prompt carries a document: one attached to this message or an earlier one of this conversation (executor.ts writes these lines). */
export function carriesADocument(prompt: string): boolean {
  return /^\[(?:Attached|Earlier) document\b/m.test(String(prompt ?? ''));
}

export const LOOK_IN_THE_MAIL = `NOTHING IS ATTACHED TO THIS MESSAGE, although the user speaks of an attachment: it hangs on a mail they got. Find that mail first with gmail_search (the company, person or thing they named, with has:attachment), then read its attachment with gmail_read_attachment and answer from it. Only when no mail fits, or they named nothing to search for, say that nothing is attached here and what you searched for. Do not call document_read for it: there is no such file on this PC.`;

/** A document that is no file here: said at once, before a card asks the person to allow reading something that does not exist. */
export function noSuchDocument(args: Record<string, unknown>, workspace: string | null): string | null {
  const file = String(args.path ?? args.filePath ?? '').trim();
  if (!file || /^[a-z][a-z0-9+.-]+:\/\//i.test(file)) return null;
  const full = path.isAbsolute(file) ? file : workspace ? path.resolve(workspace, file) : null;
  // A name with an ending may still be found by the tool itself (Downloads and the like); a bare phrase is no file name.
  if (full ? fs.existsSync(full) : /\.[A-Za-z0-9]{1,5}$/.test(file)) return null;
  if (full && path.isAbsolute(file)) return null; // the tool reports a wrong full path in its own words
  return /\.[A-Za-z0-9]{1,5}$/.test(file) ? null : `NOT DONE: "${file.slice(0, 80)}" is no file on this PC, and no approval was asked. A document in the chat is already in the message as text. A document that came by mail is found with gmail_search and read with gmail_read_attachment.`;
}
