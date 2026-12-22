import { describe, it, expect } from 'vitest';
import { wantsBackgroundWork, wantsListWork } from '../runtime/missionTools';

describe('the user says how to work: in the background, while they keep talking', () => {
  it.each([
    'Find out what\'s slowing down my computer and what is safe to optimize. Meanwhile, I want to continue talking to you.',
    'Research the three best heat pumps for an old house and do it in the background please.',
    'Clean up the Downloads folder plan, and while that runs I have other questions for you.',
    'Build the report for the quarter; in the meantime I want to ask you other things.',
    'Check all of my projects for outdated dependencies and keep talking to me while you work.',
  ])('yes: %s', (text) => { expect(wantsBackgroundWork(text)).toBe(true); });

  it.each([
    'What is 17 times 23?',
    'Meanwhile, what is the weather like?',
    'Fix the failing tests in this project and tell me what was wrong.',
    'Change the background colour of the landing page to dark blue please, thank you.',
    'Do this now, not in the background: summarise the three files in this folder for me.',
    '',
  ])('no: %s', (text) => { expect(wantsBackgroundWork(text)).toBe(false); });
});

describe('the user gives a list of jobs to be worked through', () => {
  const JOBS = '\n1. Sort the files in the inbox folder by type.\n2. Read the invoices and make a workbook of them.\n3. Write a summary of both.';
  it.each([
    'Work through this list one after another in this folder. It is fine if it takes a while; I will not be here.',
    'Please do these jobs one after the other:', 'Go through these tasks for me.', "I'm going to bed, do this:", 'Do this overnight.', 'I need this when I am back:', 'While I’m away, please do this:', "I won't be at my desk today.",
  ])('yes: %s', (lead) => { expect(wantsListWork(lead + JOBS)).toBe(true); expect(wantsBackgroundWork(lead + JOBS, { missionRunning: true })).toBe(true); });

  it.each([
    'What do you think of these three jobs?' + JOBS, 'Do not start yet, I only want to show you the list:' + JOBS + '\nWork through this list tomorrow.', 'Translate this list into German:' + JOBS,
    'Work through this list with me.', 'I am out of milk. Which shop is open?', 'Compare the hotels one after another and tell me which is best.', 'Explain step by step what overnight oats are.', '',
    // Questions with points under them: the answer was lost to "a list of jobs" (review of 2026-12-22).
    'I am out of ideas for the party. Which is better?\n- a barbecue in the garden\n- a dinner at the new Italian place',
    'Remind me of these when I get back:\n- call the plumber about the leak\n- pay the electricity bill', 'Remind me of these when I get back:\n- clean the car inside\n- fix the shelf in the hall',
    'What does "overnight oats" need?\n- how much milk per portion\n- can I use frozen berries',
    'Here is my packing list, anything missing? I am going away on Friday.\n1. passport and tickets\n2. charger and adapter', "I'm going away on Friday, check my packing list:\n1. passport and tickets\n2. charger and adapter",
    'Explain these two one after another, please:\n- what a mutex is in an OS\n- what a semaphore is in an OS', 'What should I do first when I am back?\n- clean the car inside\n- fix the shelf in the hall',
    'I am out of milk and eggs, what can I cook?\n- write me something quick\n- make it without meat',
  ])('no: %s', (text) => { expect(wantsListWork(text)).toBe(false); });

  it.each([
    "I'm out tonight.\n- sort the photos by year\n- put the invoices into a workbook", 'While I am away, do these:\n- the invoices of November\n- the summary for the tax office',
    'Overnight, please:\n1. **Convert** the videos to mp4\n2. **Rename** them by date', 'One after another, please:\n- summarise report.docx\n- translate the summary into German',
  ])('yes, the lines are the jobs: %s', (text) => { expect(wantsListWork(text)).toBe(true); });
});

describe('talking is no work order', () => {
  it.each([
    "Let's continue our conversation about the trip to Norway from yesterday", 'Can we keep chatting about my CV? What would you change in the summary?', 'Keep talking to me about the plan for the garden while I cook',
    'The installer is downloading. While it runs, what should I prepare for the setup?', 'Please keep chatting with me, I had a long day at work today.', "Let's keep chatting. Read my CV again and tell me what you think of it.", 'I would like to continue our conversation about books, which one was first?',
  ])('no: %s', (text) => { expect(wantsBackgroundWork(text)).toBe(false); });

  it.each([
    'Please research three heat pumps for an old house; meanwhile let us keep talking.', 'I want you to clean up the Downloads folder while I keep chatting with you.', 'Can you check my disks? In the meantime I want to ask you other things.',
    'Compare the two contracts and keep talking to me while you work.', 'In the background, please: the three best heat pumps for an old house.', 'While that runs I will ask other things: scan the project for old dependencies.',
  ])('yes: %s', (text) => { expect(wantsBackgroundWork(text)).toBe(true); });
});
