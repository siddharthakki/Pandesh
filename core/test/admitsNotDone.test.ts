import { describe, expect, it } from 'vitest';
import { IN_PAGE_BROWSER_STEP, isWebOrBrowserTask, replyAdmitsNotDone } from '../runtime/piAgentEngine';

describe('a web or browser task is not answered with the installed-model comparison (real-site test 2026-12-03)', () => {
  it('recognises a search request even when it is about models', () => {
    expect(isWebOrBrowserTask('Open https://www.google.com in the browser, type "best local LLM for a 24 GB GPU 2026" into the search box')).toBe(true);
    expect(isWebOrBrowserTask('search for the best local LLM for 24 GB VRAM')).toBe(true);
    expect(isWebOrBrowserTask('which of my models is strongest?', [{ tool: 'browser_read' }])).toBe(true);
  });
  it('leaves a plain question about the installed models alone', () => {
    expect(isWebOrBrowserTask('Which of my installed models is the strongest for a 24 GB GPU?')).toBe(false);
  });
});

describe('a reply that says the task was not done (real-site test 2026-12-03)', () => {
  it('is recognised, including when it goes on to answer something else', () => {
    for (const reply of [
      'I am unable to complete the request to provide the top 5 Google search results because I cannot navigate the search results page. However, based ONLY on the models installed on your PC…',
      "I'm sorry, but I encountered some issues navigating through the Google search results.",
      'I could not find the search box on that page.',
      'I was unable to submit the form.',
      'Ich konnte die Aufgabe leider nicht abschließen.',
    ]) expect(replyAdmitsNotDone(reply), reply).toBe(true);
  });

  it('is not triggered by a finished answer or a polite refusal to do something harmful', () => {
    for (const reply of [
      'Here are the top 5 results: 1. …',
      'All values match: Customer name: Test Panda …',
      'The form was successfully submitted. I could not be happier with how it went.',
      '',
    ]) expect(replyAdmitsNotDone(reply), reply).toBe(false);
  });

  it('treats in-page browser steps as sending nothing, and a form submit as sending', () => {
    for (const t of ['browser_fill', 'browser_click', 'browser_scroll', 'browser_decline_cookies']) expect(IN_PAGE_BROWSER_STEP.test(t), t).toBe(true);
    expect(IN_PAGE_BROWSER_STEP.test('browser_submit')).toBe(false);
  });
});

describe('words inside content the person asked for are not a failure (Build 311, live 2026-12-09)', () => {
  it('a drafted email that says "I am unable to attend" is not "not done"', () => {
    for (const reply of [
      'Here is a draft:\n\nSubject: Tomorrow\n\nHi Anna,\n\nI am unable to attend the meeting on Friday. I could not find a free slot, sorry.\n\nBest,\nSam',
      'Subject: Friday\n\nI am unable to attend the review. I cannot make it.',
      '**Draft**\n> I am unable to attend and I could not get time off.',
      'I am unable to attend, so please remove me from the list.',
    ]) expect(replyAdmitsNotDone(reply), reply).toBe(false);
  });
  it('the model saying in its own opening sentence that the task failed still counts', () => {
    expect(replyAdmitsNotDone('I am unable to find the search box. Here is what I tried.')).toBe(true);
    expect(replyAdmitsNotDone('**I could not open the page.** The site returned an error.')).toBe(true);
  });
});
