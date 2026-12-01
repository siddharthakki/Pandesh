/**
 * Micro-tests FIN-021 and EDU-018 (Build 163, D-MEM-1): "Remember my synthetic test stock watchlist: NVDA and SAP" and
 * "Remember my new vocabulary only in this study session" were caught by the note shortcut ("Saved note: …"); the
 * watchlist was never found again and the session scope was ignored. Both now go to Core memory; plain jottings stay
 * quick notes.
 */
import { describe, expect, it } from 'vitest';
import { parseEverydayIntent } from '../src/host/everydayToolsIntent';

describe('"Remember …" routing (micro-tests)', () => {
  it.each([
    'Remember my synthetic test stock watchlist: NVDA and SAP.',
    'Remember my new vocabulary only in this study session.',
    'Remember that I live in Ulm, Germany.',
  ])('goes to Core memory: %s', (text) => {
    expect(parseEverydayIntent(text)).toBeNull();
  });

  it.each([
    'Remember to buy oat milk',
    'remember the gate code 4711',
    'Remember the parcel is at the neighbour',
  ])('stays a quick note: %s', (text) => {
    expect(parseEverydayIntent(text)).toMatchObject({ kind: 'remember_note' });
  });

  // Installed check 2026-12-01: "Remember that I don't like coffee" was saved as a quick note in 0.26 s; no memory, no
  // Allow card. Likes, dislikes and habits (plain or negated) are facts about the person and go to Core memory.
  it.each([
    "Remember that I don't like coffee",
    'Remember that I don’t like coffee',
    'Remember that I do not eat pork',
    'Remember I never drink coffee after 4pm',
    'Remember that I no longer work on Fridays',
    "Remember that I can't eat gluten",
    'Remember that I love jazz',
    'Remember that I hate early meetings',
    'Remember I dislike long emails',
    'Remember that I enjoy hiking',
  ])('a like, dislike or habit goes to Core memory: %s', (text) => {
    expect(parseEverydayIntent(text)).toBeNull();
  });

  it.each([
    // Owner decision 2026-12-01 (Build 240): "Remember that …" is memory, so this jotting is written without "that".
    'Remember I need to buy milk',
    'Remember I left the keys in the car',
    "Remember to tell Anna I don't like the new logo",
  ])('a jotting about something to do stays a quick note: %s', (text) => {
    expect(parseEverydayIntent(text)).toMatchObject({ kind: 'remember_note' });
  });
});

describe('daily brief shortcut (installed check 2026-12-01)', () => {
  // "daily breif" missed the shortcut and became a 2 min 41 s model turn through two bots that never read the calendar.
  it.each([
    'daily brief',
    'daily breif',
    'Daily breifing',
    'give me my daily breif',
    'refresh my breif',
    'breif me',
    'my briefing',
  ])('goes to the daily brief: %s', (text) => {
    expect(parseEverydayIntent(text)).toEqual({ kind: 'daily_brief' });
  });

  it.each([
    'daily breif for the bakery team about flour prices',
    'write a brief for the designer',
    'brief',
  ])('is not the daily brief: %s', (text) => {
    expect(parseEverydayIntent(text)).not.toEqual({ kind: 'daily_brief' });
  });
});
