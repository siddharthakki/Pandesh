import { describe, expect, it } from 'vitest';
import { classifyStatusRequest } from '../runtime/assistantStatus';
import { asksForMemoryToo, formatDiskSpace, isDiskSpaceRequest } from '../runtime/directSystemAnswers';
import { namedDiskTargets, observationCoversRequest } from '../runtime/diskObservation';
import { reminderSubject } from '../runtime/callVerifiers';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';
import { messageGroups, selectChatTools } from '../runtime/chatToolSelection';
import { carriesADocument, noSuchDocument, speaksOfAnAttachment } from '../runtime/missingAttachment';
import { requestedInputsNotFound } from '../runtime/blockedNextStep';
import { ungroundedValues } from '../runtime/outputChecks';
import { writesALetter } from '../runtime/draftText';
import * as os from 'node:os';

// What an everyday round of 48 plain requests found on 2026-12-23. The wordings here are others than the ones asked there.

describe('a right result is not talked down', () => {
  it('a word that describes the path written next to it is no second folder', () => {
    const read = [{ args: { dirPath: 'D:\\Work\\Bills 2026'.replace(' 2026', '-2026') } }];
    for (const ask of ['What is in that invoice folder D:\\Work\\Bills-2026?', 'Which files are in D:\\Work\\Bills-2026, my paperwork folder?', 'List the names in the bills folder at D:\\Work\\Bills-2026',
      'Welche Dateien sind in dem Rechnungen Ordner D:\\Work\\Bills-2026?', 'Zeig mir die Dateien im Ordner D:\\Work\\Bills-2026']) expect(observationCoversRequest(ask, read), ask).toEqual({ covered: true, missing: [] });
  });
  it('a folder that really is another one is still missing', () => {
    expect(observationCoversRequest('Which files are in the inbox folder and in D:\\Work\\Bills-2026?', [{ args: { dirPath: 'D:\\Work\\Bills-2026' } }]).missing).toEqual(['inbox']);
    expect(namedDiskTargets('Welche Dateien liegen im Ordner Belege?')).toEqual(['belege']);
    expect(observationCoversRequest('What is in that invoice folder D:\\Work\\Bills-2026?', [{ args: { dirPath: 'D:\\Work' } }]).covered).toBe(false);
  });
  it('a reminder whose text stands elsewhere is not held against the words of the request', () => {
    for (const ask of ['Go through D:\\Work\\plan.txt and set a reminder for every deadline, the day before at 8 am.', 'Add reminders for the appointments in D:\\Work\\dates.md at 7:30.', 'Look at the list and remind me of all of them on their day.', 'Create reminders for each birthday listed in family.csv']) expect(reminderSubject(ask), ask).toBeNull();
    // Said by the person, so still compared.
    expect(reminderSubject('Remind me tomorrow at 9 to water all the plants')).toMatch(/^water all the plants/);
    expect(reminderSubject('Set a reminder for the dentist on Friday at 10')).toMatch(/dentist/);
    expect(reminderSubject('Add a reminder to pay each invoice on Monday')).toMatch(/^pay each invoice/);
  });
  it('a checklist saved as a file is a file, not an entry in the to-do list', () => {
    const opts = { fileExists: () => true };
    for (const said of ['I have created your moving checklist and saved it as `D:\\Work\\moving.pdf`.', 'I created a shopping to-do list at D:\\Work\\shop.pdf.', "I've updated the task list and saved it to D:\\Work\\week.docx."]) expect(withholdUnsupportedActionClaims(said, ['export_document_pdf'], opts).withheld, said).toEqual([]);
    expect(withholdUnsupportedActionClaims("I've created your checklist. You can find it at `D:\\Work\\moving.pdf`.", ['export_document_pdf'], opts).withheld).toEqual([]);
    expect(withholdUnsupportedActionClaims("I've created the task 'Pay rent' and saved notes.txt.", ['write_file'], opts).withheld).toHaveLength(1);
    expect(withholdUnsupportedActionClaims('I have created your moving checklist and saved it as moving.pdf.', ['export_document_pdf'], { fileExists: () => false }).withheld[0].kind).toBe('missing_file');
    expect(withholdUnsupportedActionClaims('I have created your moving checklist and saved it as moving.pdf.', ['read_file'], opts).withheld).toHaveLength(1);
    expect(withholdUnsupportedActionClaims('I have created your moving checklist.', ['export_document_pdf'], opts).withheld).toHaveLength(1);
  });
});

describe('an instant answer covers the whole request or is not given', () => {
  it('a question about a thing is no order to list it', () => {
    for (const ask of ['What is a reminder?', 'Which is better, a reminder or a calendar entry?', 'How do reminders work?', 'What are reminders for?', 'Explain what a reminder does', 'How is a reminder different from a task?', "What's the difference between a notification and an alert?"]) expect(classifyStatusRequest(ask), ask).toBeNull();
  });
  it('a second thing asked for, or a choice the list does not make, goes to the model', () => {
    for (const ask of ['What reminders do I have, and what is the weather like?', 'Show my reminders and my calendar', 'What reminders do I have on Friday?', 'Which reminders are about the car?', 'What background tasks are running and what is in my inbox?', 'What reminders do I have next week?']) expect(classifyStatusRequest(ask), ask).toBeNull();
  });
  it('the plain list stays instant', () => {
    for (const ask of ['What reminders do I have?', 'Show me my upcoming reminders', 'Do I have any reminders today?', 'List all my open reminders please', 'What reminders do I have this week?']) expect(classifyStatusRequest(ask), ask).toEqual(['reminders']);
    expect(classifyStatusRequest('Show my reminders and notifications')).toEqual(['notifications', 'reminders']);
  });
  it('free space and free memory are answered together, anything more is not', () => {
    const out = JSON.stringify({ RAM: { TotalGB: 64, FreeGB: 16 }, Disks: [{ DeviceId: 'C:', TotalGB: 100, FreeGB: 40 }] });
    for (const ask of ['How much free memory and disk space do I have?', 'How much RAM and storage is left on this PC?', 'free disk space and RAM?']) { expect(isDiskSpaceRequest(ask), ask).toBe(true); expect(asksForMemoryToo(ask), ask).toBe(true); }
    expect(formatDiskSpace(out, [], true)).toContain('**Memory (RAM):** 16 GB free of 64 GB (25% free)');
    expect(formatDiskSpace(out, [])).not.toContain('RAM');
    expect(formatDiskSpace(JSON.stringify({ Disks: [{ DeviceId: 'C:', TotalGB: 100, FreeGB: 40 }] }), [], true)).toBeNull();
    for (const ask of ['How much disk space is left and how busy is the CPU?', 'How much free disk space and what is the GPU temperature?', 'How do I check my free disk space?', 'What is the difference between RAM and disk space?']) expect(isDiskSpaceRequest(ask), ask).toBe(false);
  });
});

describe('the day\'s briefing has many names', () => {
  it('each brings the briefing and not the Bots', () => {
    for (const ask of ['Can I get my daily brief?', 'my brief please', 'Give me the briefing', "Today's overview, please", 'Gib mir meinen Tagesüberblick', 'Was steht heute an?', 'Überblick über meinen Tag bitte']) { const g = messageGroups(ask); expect(g.has('briefing'), ask).toBe(true); expect(g.has('bots'), ask).toBe(false); }
  });
  it('a letter, a text and a routine are what they were', () => {
    for (const ask of ['Schreib einen Brief an die Bank', 'Write my brief for the designer', 'Keep it brief']) expect(messageGroups(ask).has('briefing'), ask).toBe(false);
    expect(messageGroups('Give me my daily brief every morning').has('bots')).toBe(true);
    expect(messageGroups('Ask the Inbox Assistant for my daily brief').has('bots')).toBe(true);
  });
});

describe('"the attached PDF" with nothing attached is looked for in the mail', () => {
  it('hears an attachment in English and German', () => {
    for (const ask of ['What does the attached invoice say about the due date?', 'How much is the phone bill? The PDF is attached.', 'Was steht in der angehängten Rechnung?', 'Wann läuft der Vertrag aus? Er ist im Anhang.']) expect(speaksOfAnAttachment(ask), ask).toBe(true);
    for (const ask of ['Read D:\\Work\\bill.pdf, it is attached to my notes', 'Send the attached file to Tom', 'Which monitor is attached to the PC?', 'What does the bill say?']) expect(speaksOfAnAttachment(ask), ask).toBe(false);
  });
  it('a document in the chat wins', () => {
    expect(carriesADocument('Was steht in der angehängten Rechnung?\n\n[Attached document: r.pdf — extracted locally via x]\n')).toBe(true);
    expect(carriesADocument('And the total?\n\n[Earlier document in this conversation: r.pdf]\n')).toBe(true);
    expect(carriesADocument('What is an [Attached document line?')).toBe(false);
  });
  it('the mail tools are offered, also for the latest bill', () => {
    const names = ['gmail_search', 'gmail_read_attachment', 'document_read', 'get_system_info'];
    expect(selectChatTools(names, { requestText: 'What does the attached form ask for?', previousUserText: '', recentToolNames: [], alsoNeeded: ['email'] }).offered.has('gmail_read_attachment')).toBe(true);
    for (const ask of ['How much was my last electricity bill?', 'Show me the latest invoice', 'Wie hoch war die letzte Stromrechnung?']) expect(messageGroups(ask).has('email'), ask).toBe(true);
  });
  it('a phrase is no file: no card asks to read it', () => {
    expect(noSuchDocument({ path: 'the attached document' }, null)).toMatch(/no approval was asked/);
    expect(noSuchDocument({ path: 'my bill' }, os.tmpdir())).toMatch(/no file on this PC/);
    for (const p of ['bill.pdf', 'C:\\x\\bill', os.tmpdir()]) expect(noSuchDocument({ path: p }, null), p).toBeNull();
  });
});

describe('day 6 (27 December 2026)', () => {
  const text = (r: unknown) => String((r as { t?: string } | undefined)?.t ?? '');
  it('a word of the sentence in the file name is no missing file when the right one is read next', () => {
    const gone = { tool: 'read_file', status: 'failed', args: { filePath: 'after meeting.txt' }, result: { t: 'Error: File not found: D:\\x\\after meeting.txt' } };
    const ask = 'Who has to do what after meeting.txt? Put it into todo.md.';
    expect(requestedInputsNotFound(ask, [gone, { tool: 'read_file', status: 'completed', args: { filePath: 'meeting.txt' } }], text)).toEqual([]);
    expect(requestedInputsNotFound(ask, [gone, { tool: 'read_file', status: 'completed', args: { filePath: 'other.txt' } }], text)).toEqual(['after meeting.txt']);
  });
  it('an amount in the spelling of the other language was read', () => {
    expect(ungroundedValues('It costs 11,250.00 EUR, 2,500.00 EUR down, 82.50 a day', 'kostet 11.250,00 EUR, davon 2.500,00 EUR; 82,50 am Tag')).toEqual([]);
    expect(ungroundedValues('It costs 11,350.00 EUR', 'kostet 11.250,00 EUR')).toEqual(['11,350.00']); expect(ungroundedValues('version 1.2.4', 'version 1.2.3')).toEqual(['1.2.4']);
  });
  it('a letter for a file is one, unless its words are given', () => {
    for (const t of ['Übersetze brief.txt ins Englische und speichere es als letter-en.txt.', 'Schreib einen Brief an den Vermieter in brief.txt', 'Write a letter to the bank, save it as bank.md']) expect(writesALetter(t)).toBe(true);
    for (const t of ['Write a letter with exactly this text: Hallo', 'Make list.txt from recipe.txt', 'Schreib den Brief wörtlich ab']) expect(writesALetter(t)).toBe(false);
  });
});
