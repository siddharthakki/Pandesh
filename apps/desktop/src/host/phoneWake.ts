/**
 * Whether the first words of a voice near the phone were "Hey Pandesh". The phone sends at most 2.5 seconds, only while its owner has switched that
 * on; they are turned into text here, compared, and forgotten. The name is not in any dictionary, so the ways a recogniser writes it count too.
 */
const CALL = /^(?:\W*(?:hey|hei|hay|he|hi|hallo|hello|ok|okay|oh)\b)[\s,.!-]{1,3}(?:(?:p|b)[aeo]n+[dt]?(?:esh|ash|ish|ush|isch|asch|esch|es|ash?a|a\s?sh|ach|ech|eesh|ice|a)|jarvis|dscharwis)\b/i;
export const calledPandesh = (transcript: string): boolean => CALL.test(transcript.normalize('NFKC').trim());

/** 16 kHz, mono, 16 bit, a little over what the phone ever sends. */
export const WAKE_MOST_BYTES = 44 + 16_000 * 2 * 4;
