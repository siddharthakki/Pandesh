import { describe, expect, it } from 'vitest';
import { routeSendWhileRunning, wordForCard } from '../src/host/composerRouting';

describe('a message typed while a task works', () => {
  it.each([
    'What is 17 times 23?',
    'Quick question: what is 17 times 23?',
    'Is Ulm in Bavaria or Baden-Württemberg?',
    'btw how many days until Christmas',
    'Can you tell me the capital of Australia?',
    'Who wrote Faust?',
  ])('is answered alongside, without touching the task: %s', (text) => {
    expect(routeSendWhileRunning(text)).toBe('side_question');
  });

  it.each([
    'Also include the line count in each summary',
    "Don't include report_9",
    'Can you also add a title at the top?',
    'Make it shorter',
    'steer: skip the last two files',
    'Only the first three files please',
    'one more person is coming', 'and sort them by date', 'leave a day later but same budget', 'write it in german', 'Gotta go to bed soon, finish the report',
  ])('adjusts the running task: %s', (text) => {
    expect(routeSendWhileRunning(text)).toBe('steer');
  });

  it.each([
    'Write a Python script that renames every photo in my Pictures folder by date',
    'Draft the quarterly newsletter and save it as newsletter.md',
    'after that, open my mail', 'when you are done, write me a summary of my week', 'next create a folder called Taxes', 'remind me tomorrow at 9 to call the bank', 'open spotify', 'thanks', 'danach öffne meine Mail',
    '',
    'Please research the best local models for coding and compare them in a table with sources and prices for each, then write the findings up in a report with a recommendation for my RTX 3090. Include benchmarks where you can find them and note anything that looks unreliable or outdated, then list follow-up questions for me.',
  ])('is a separate request that waits its turn: %s', (text) => {
    expect(routeSendWhileRunning(text)).toBe('queue');
  });

  it('never lets a long question hide a new job', () => {
    const long = `How would you build ${'a very large system '.repeat(20)}?`;
    expect(routeSendWhileRunning(long)).toBe('queue');
  });
});

describe('a correction typed while a task works', () => {
  it.each([
    'No wait, make it for RTX 5090.',
    'no, I meant the RTX 5090',
    'Sorry, I meant RTX 5090',
    'Scratch that, do it for the 5090',
    'Wait, make it for the RTX 5090',
    'Nope, change it to Berlin',
    'Make that RTX 5090 instead',
    'Actually use bullet points instead', 'actually use the archive copy', 'actualy put it in the other folder', 'not the blue one, the green one', 'use euros not dollars', 'oh and make it 5 people instead of 4',
    'the pears should be yellow, not green', 'wrong folder, take the one on D', 'nee, doch lieber auf deutsch', 'ich meinte die Rechnung von März', 'nicht Berlin, Hamburg',
  ])('replaces the request: %s', (text) => {
    expect(routeSendWhileRunning(text)).toBe('correct');
  });

  it.each([
    ['No, what is 17 times 23?', 'side_question'],
    ['no thanks', 'queue'],
    ['No', 'queue'],
    ['Quick question: what is the capital of Peru?', 'side_question'],
    ['Also include the line count in each summary', 'steer'],
    ['Write a Python script that renames every photo in my Pictures folder by date', 'queue'],
  ] as const)('is not mistaken for a correction: %s', (text, expected) => {
    expect(routeSendWhileRunning(text)).toBe(expected);
  });
});

describe('opening a place in the window while a task works', () => {
  // navigate_to only changes what the window shows, so it is answered alongside the task instead of waiting behind it.
  it.each([
    'Take me there', 'take me to Google account setup', 'Open Settings', 'Show my connected services',
    'Open Software Discovery', 'Go to my Projects', 'Take me to the permission settings',
  ])('is answered alongside: %s', (text) => {
    expect(routeSendWhileRunning(text)).toBe('side_question');
  });

  it.each([
    ['open the project folder and fix the failing tests', 'queue'],
  ] as const)('real work still waits its turn: %s', (text, expected) => {
    expect(routeSendWhileRunning(text)).toBe(expected);
  });
});

describe('a word for an open card', () => {
  it.each(['no', 'No.', 'nein danke', 'nope!', "don't", 'lieber nicht'])('%s declines', (t) => expect(wordForCard(t)).toBe('no'));
  it.each(['yes', 'Ja!', 'ok', 'go ahead', 'yes please'])('%s approves nothing and points at the card', (t) => expect(wordForCard(t)).toBe('yes'));
  it.each(['no, put it in the other folder', 'yes but use the green one', 'no idea', 'what does it do?', 'not now, later', ''])('%j goes its own way', (t) => expect(wordForCard(t)).toBeNull());
});
