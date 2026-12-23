/**
 * Word rules that decide for the model before it is asked. Found by a source hunt on 22 Dec 2026: ordinary requests lost their file tools,
 * went to a web search or got a canned status. Every sentence here is one that went wrong, or its neighbour that must stay as it is.
 */
import { describe, expect, it } from 'vitest';
import { selectChatTools, toolsInGroups } from '../runtime/chatToolSelection';
import { asksAboutConversationTask, classifyStatusRequest } from '../runtime/assistantStatus';
import { asksForTextOnly } from '../runtime/makeIntent';
import { isPublicResearchTask } from '../runtime/piAgentEngine';

const ALL = ['request_tools', 'resolve_time', 'calculate', 'memory_recall', 'list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'find_files', 'move_file', 'copy_file', 'open_local_file',
  'find_duplicate_files', 'web_research', 'create_reminder', 'list_reminders', 'calendar_list_events', 'gmail_search'];
const offered = (requestText: string) => selectChatTools(ALL, { requestText }).offered;

describe('a question about a file keeps the file tools', () => {
  it.each([
    'How many rows does customers.csv have?', 'What is the total in expenses.csv?', 'Who signed contract_2024.txt?', 'What does settings.json set as the language?', 'Where is error 504 in server.log?',
    'Lösche die leeren Ordner', 'Benenne alle Fotos in diesem Ordner um', 'Verschiebe die Bilder vom Urlaub in einen neuen Ordner', 'Welche Dateien sind größer als 1 GB?', 'Zeig mir, was im Ordner Rechnungen liegt',
    'Öffne die Tabelle mit den Ausgaben', 'Räume den Desktop auf', 'Sortiere die Fotos nach Jahr',
  ])('%s', (q) => { expect(offered(q).has('read_file')).toBe(true); expect(offered(q).has('list_directory')).toBe(true); });

  it.each(['What is the capital of Australia?', 'Who wrote Faust?', 'Was ist die Hauptstadt von Australien?', 'Wer hat Faust geschrieben?', 'Erkläre mir kurz die Photosynthese', 'hey, how is it going'])('general talk stays light: %s', (q) => {
    expect(offered(q).has('read_file')).toBe(false); expect(offered(q).has('request_tools')).toBe(true);
  });

  it('a German reminder brings the reminder tools', () => {
    for (const q of ['Erinnere mich morgen um 9 an den Zahnarzt', 'Welche Erinnerungen habe ich?']) expect(offered(q).has('create_reminder'), q).toBe(true);
    expect(offered('Ich erinnere mich gern an den Sommer').has('read_file')).toBe(false);
  });

  it('request_tools can bring the base file tools back when they were left out', () => {
    expect(toolsInGroups(ALL, ['files_more'])).toEqual(expect.arrayContaining(['read_file', 'list_directory', 'search_content', 'find_files', 'move_file', 'find_duplicate_files']));
    expect(toolsInGroups(ALL, ['reminders'])).not.toContain('read_file');
  });
});

describe('work on the person\'s own things is no web research', () => {
  it.each([
    'Summarize the recent updates in the changelog', 'Open the latest release notes and summarize the updates', 'Compare the prices in the two supplier offers and tell me which is cheapest', 'Find the cheapest item in the price list',
    'Find the cron jobs in this script and list them', 'Find the open positions in the portfolio sheet and sum them', 'Search the code for the function that calculates the price', 'List the latest updates Windows installed',
    'Which jobs are currently running in Task Scheduler?', 'Compare the prices in both quotes', 'Find the price column in the table and round it',
  ])('%s', (q) => expect(isPublicResearchTask(q)).toBe(false));

  it.each([
    'Find open Product Manager jobs in Ulm', 'Find the cheapest RTX 5090 in Germany', 'Compare prices for a 27 inch monitor', 'What are the latest news about local AI models?', 'Search the web for the latest llama.cpp release',
    'Find remote developer positions in Germany', 'Search online for the price of the item in my list', 'Find the latest benchmarks for Qwen4', 'Compare the prices of flights to Oslo', 'Find the cheapest table for a small kitchen', 'Find the latest open source model releases', 'Compare prices for coffee tables and lamps', 'Find jobs within 20 minutes of Ulm', 'Find the cheapest document shredder',
  ])('still searched: %s', (q) => expect(isPublicResearchTask(q)).toBe(true));
});

describe('a canned status answers only a question about Pandesh itself', () => {
  it.each([
    'Write an email to tell Anna the report is finished', 'How do I write an email asking for a status update?', 'Is there still an unread email from the bank?', 'Why did the mail merge in Word stop before it was finished?',
    'How do I turn off notifications in Windows 11?', 'Explain how push notifications work on Android', 'Can you show me how to set up mail notifications in Outlook?', 'Which reminder apps do you recommend?',
    'What should I say in a reply to an email that is still open?',
  ])('%s', (q) => { expect(classifyStatusRequest(q)).toBeNull(); expect(classifyStatusRequest(q, true)).toBeNull(); });

  it.each([
    ['How do notifications work in Pandesh?', 'notifications'], ['Why did I not get a notification?', 'notifications'], ['Show my reminders', 'reminders'], ['What is the status of my Gmail organization?', 'gmail'],
    ['How far are you with sorting my inbox?', 'gmail'], ['How many emails have been organized?', 'gmail'], ['Is the email labelling finished?', 'gmail'],
  ])('%s', (q, topic) => expect(classifyStatusRequest(q)).toEqual([topic]));

  it('a follow-up question about the subject of the task goes to the model', () => {
    expect(asksAboutConversationTask('Is the script ready for Python 3.12 or does it need changes?', 'Write a script that renames my photos')).toBe(false);
    expect(asksAboutConversationTask('How do I add a progress bar to the spreadsheet?', 'Make a spreadsheet for the budget')).toBe(false);
    for (const q of ['Is the script ready?', 'Status of the script?', 'How far is the script?', 'Any progress on the script?', 'Is the spreadsheet script finished yet?']) expect(asksAboutConversationTask(q, 'Write a script that fills the spreadsheet'), q).toBe(true);
  });
});

describe('TEXT ONLY is said only when the person wants only text', () => {
  it.each([
    'Create an Excel sheet with my monthly expenses: rent 900, food 350, car 180', 'Make a Word document with the meeting notes below', 'Create a workbook for the 2027 budget', 'Make a chart of the sales figures in Excel',
    'Write a report about the Q3 numbers and put it on my desktop', 'Create a note with the shopping list', 'Rename the photos but do not touch the videos', 'Sort the files into folders by year, never delete anything',
    'Add the dentist appointment on Tuesday at 3 and don\'t change anything else', 'Save the summary as summary.md, don\'t open it',
    'write a bedtime story for a 6 year old and make a lovely page out of it, story.html. draw at least 3 pictures for it yourself, so no internet needed', 'Write a poem about winter and put it into poem.txt',
  ])('%s', (q) => expect(asksForTextOnly(q)).toBe(false));

  it.each([
    'Draft a polite email declining a meeting, do not send it', 'Write a short poem about winter', 'Suggest three names for a cat', 'Plan a week of dinners. Don\'t create any reminders.', 'Make a table that compares cats and dogs',
    'Create a cheat sheet of git commands', 'How do I make a chart in Excel?', 'Explain the difference between Word and Excel', 'Write a report about bees',
  ])('still text: %s', (q) => expect(asksForTextOnly(q)).toBe(true));
});
