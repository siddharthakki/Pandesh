/** A long order to build something in the open folder gets the tools of the bench, not those its many words happen to name (drawnWork.ts). */
import { describe, expect, it } from 'vitest';
import { selectChatTools } from '../runtime/chatToolSelection';
import { longOrderBench } from '../runtime/drawnWork';

const ALL = ['read_file', 'write_file', 'run_checks', 'list_directory', 'inspect_page', 'verify_web_artifact', 'media_inspect', 'request_tools', 'calculate', 'calendar_list_events', 'gmail_search', 'create_reminder', 'phone_status', 'delegate_to_opencode', 'image_generate', 'web_research', 'memory_remember', 'windows_volume'];
const SITE = `This folder is the website of my flower shop. Make it new, in German and in English, for the phone and for the computer. The start page shows my logo and a picture, tells in a few words who we are and leads to the order. The order has five steps: choose the flowers, choose the card and a note, pick up or delivery with a day and a time, name and phone, and at the end everything once more with the sum before it is confirmed. A calendar for the day is not needed, a list of the next days is enough. Opening hours, the address, the phone number and the e-mail address are not known yet: write clearly that they are missing and remember to list them in NOTES.md. Guests can search the flowers by name. Use the images that are in the folder. The old page lies in the folder old and stays as it is. When it is done, build it, open it at phone size and at computer size, order something yourself and repair what is wrong.`;
const offered = (requestText: string, folderOpen = true) => [...selectChatTools(ALL, { requestText, folderOpen } as never).offered];

describe('a long order', () => {
  it('for a website: the bench, and nothing of the calendar, the mailbox or the phone', () => {
    const t = offered(SITE); expect(t).toEqual(expect.arrayContaining(['read_file', 'write_file', 'run_checks', 'inspect_page', 'verify_web_artifact', 'media_inspect', 'request_tools']));
    for (const no of ['calendar_list_events', 'gmail_search', 'create_reminder', 'phone_status', 'delegate_to_opencode', 'windows_volume', 'image_generate']) expect(t).not.toContain(no);
  });
  it('that asks for something beyond the folder, a short one, and one without a folder: the words choose as always', () => {
    const page = new Set(['page']);
    for (const more of ['Remind me tomorrow to look at it.', 'Take the prices from my mailbox.', 'Research what other shops do.', 'See https://example.com for the style.', 'Erinnere mich morgen daran.', 'Schick mir danach eine Mail.', 'Let the coding agent do the tests.']) expect(longOrderBench(`${SITE} ${more}`, page), more).toBeNull();
    expect(longOrderBench('Make me a website for my flower shop.', page)).toBeNull(); expect(longOrderBench(SITE, new Set(['letter']))).toBeNull(); expect(offered(`${SITE} Remind me tomorrow to look at it.`)).toContain('create_reminder');
    for (const no of ['I used it on my phone like a guest.', 'Ich habe es auf meinem Handy angesehen.', 'It runs at http://localhost:4173/.']) expect(longOrderBench(`${SITE} ${no}`, page), no).not.toBeNull();
    for (const more of ['Then send it to my phone.', 'Schick es dann auf mein Handy.', 'Put the days in my calendar.']) expect(longOrderBench(`${SITE} ${more}`, page), more).toBeNull();
    expect(longOrderBench(SITE, page)).toMatchObject({ page: true, files: true }); expect(longOrderBench(SITE, new Set(['script']))).toMatchObject({ page: false, files: true });
  });
});
