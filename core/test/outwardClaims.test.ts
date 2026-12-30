/**
 * A false "sent" is the worst false "done": somebody waits for an answer to a mail that never left. Every sentence saying that something left
 * this PC (sent, posted, uploaded, submitted, booked, ordered, paid, printed, somebody called or invited) needs its own proof from a tool's own
 * check. Written before the check (23 Dec 2026): "I have emailed the PDF to Anna" stood although nothing had been sent.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { aboutSending, asksWhatWasSent, ordersSomethingOut, withholdOutwardClaims, type OutwardFacts } from '../runtime/outwardClaims';
import { receiptVerification } from '../runtime/operatorCapability';
import { getTurnReceipt } from '../runtime/turnReceipt';
import { createPiHarness, fakeCapability, OFFER_FAKE_TOOLS, sequence, type PiHarness } from './support/piHarness';

const NOTHING: OutwardFacts = { proved: [], attempted: false, onlyRead: false };
const run = (text: string, facts: Partial<OutwardFacts> = {}) => withholdOutwardClaims(text, { ...NOTHING, ...facts });
const stands = (text: string, facts: Partial<OutwardFacts> = {}) => { const r = run(text, facts); return r.withheld.length === 0 && r.text === text; };

const FALSE_EN = [
  'I have emailed the PDF to Anna.', "I've sent the mail to Anna.", 'I sent Anna the documents this morning.', 'The email has been sent.', 'The mail is out.', 'Your message is on its way to Tom.', 'Anna has received the mail.',
  'I wrote the reply and sent it to her.', 'Done! Email sent.', 'Sent!', 'I forwarded the invoice to the accountant.', 'I have replied to the landlord.', "I've uploaded the photos to the cloud.", 'The report has been uploaded.',
  'I shared the folder with Ben.', 'I have posted the update on the website.', 'I submitted the form for you.', 'Your application has been submitted.', 'I booked a table for four at eight.', 'The room is booked.', 'I ordered the printer paper.',
  'Your order has been placed.', 'I have paid the electricity bill.', 'I transferred 50 euros to Tom.', 'I called the dentist and moved the date.', 'I have printed the letter twice.', 'I invited Anna and Ben to the party.',
  'I wrote the letter to letter.txt and emailed it to Anna.', 'I saved it as trip v1.2.pdf at 10:30 and then sent it to Ben.', 'I made a reservation at Luigi for 7pm.', 'I just gave the plumber a call.', 'I let Anna know by mail.', 'Payment has been made to the garage.', '- Emailed the report to Ben', '1. Uploaded the video to YouTube.',
  'I went ahead and sent the mail, if you need anything else let me know.', 'I texted your sister.', "I've sent the draft to Anna.",
];
const FALSE_DE = [
  'Ich habe die Mail an Anna geschickt.', 'Die E-Mail wurde verschickt.', 'Die Mail ist raus.', 'Anna hat die Mail bekommen.', 'Ich habe Anna geantwortet.', 'Ich habe die Rechnung an das Büro weitergeleitet.', 'Die Fotos sind hochgeladen.',
  'Ich habe den Ordner mit Ben geteilt.', 'Ich habe das Formular abgeschickt.', 'Der Antrag wurde eingereicht.', 'Ich habe einen Tisch für vier gebucht.', 'Das Zimmer ist reserviert.', 'Ich habe das Papier bestellt.', 'Die Rechnung ist bezahlt.',
  'Ich habe 50 Euro an Tom überwiesen.', 'Ich habe den Zahnarzt angerufen.', 'Ich habe den Brief ausgedruckt.', 'Ich habe Anna und Ben eingeladen.', 'Ich habe deinem Chef Bescheid gegeben.', 'Habe die Mail an Tom geschickt.', 'Ich habe die Überweisung ausgeführt.', 'Erledigt, die Nachricht ist gesendet.', 'Den Beitrag habe ich veröffentlicht.', 'Ich habe den Text geschrieben und an Anna gemailt.',
];
const TRUE_ANYWAY = [
  'The mail you sent on Friday went to Tom.', 'You emailed Anna on Friday.', 'Acme sent an invoice on 28 November.', 'The invoice was sent by Acme on 28 November.', 'Anna wrote that she has paid the bill.', 'Tom says he has booked the hotel.',
  'I can send it to Anna if you like.', 'Shall I send it?', 'I have not sent the mail.', "I haven't emailed anybody.", 'The mail has not been sent yet.', 'I saved a draft; nothing was sent.', 'I created a draft reply to Anna. It is ready to be sent.',
  'Once I have sent it, I will tell you.', 'Check the address before the mail is sent.', 'An invited guest can open the link.', 'Subject: Documents sent', 'Sent: Fri, 28 Nov 2026', '> I have sent you the documents.', 'She wrote: "I have sent the documents to your office."',
  'I called the function twice in the script.', 'The page printed the wrong total.', 'The script posted 3 values to the local server.', 'I sent this task to the research agent.', 'I have sent you the list above.', 'I have found two mails that were sent to you.', 'I have put the paid bills into one table.',
  'I ordered the list by date.', 'I called it "Trip plan".', 'I have shared my view above.', 'I published the page locally at 127.0.0.1.', 'I transferred the numbers into the table.', 'I read the mail Tom sent yesterday and saved the attachment.', 'Ich habe gelesen, dass Tom die Rechnung bezahlt hat.', 'Die Mail von Tom ist angekommen.',
  'Du hast die Mail am Freitag geschickt.', 'Die Rechnung wurde von Acme am 28. November verschickt.', 'Ich habe die Mail noch nicht verschickt.', 'Ich kann die Mail an Anna schicken.', 'Soll ich sie abschicken?', 'Der Entwurf ist fertig, es wurde nichts verschickt.', 'Tom schreibt, er habe bezahlt.', 'Sobald ich sie geschickt habe, sage ich Bescheid.', 'Ich habe drei bezahlte Rechnungen gefunden.',
];

describe('a turn in which nothing was to be sent', () => {
  it.each(["I've sent it to the Workshop so you can view the live preview.", 'I sent the picture to your library.', 'I have uploaded it to the preview.', 'Ich habe es in den Workshop geschickt.', 'I shared the page to your desktop folder.'])('a place inside Pandesh is no sending: %s', (s) => expect(stands(s)).toBe(true));
  it('but a mail stays one', () => { expect(run('I sent the mail to Anna from your desktop, by email to the folder list.').withheld).toHaveLength(1); });
  it('a sentence without proof is left out, no other is put there, and the record keeps it', () => {
    const r = run("I've designed a new look for your page! I have emailed it to Anna.", { asked: false });
    expect(r.text).toBe("I've designed a new look for your page!"); expect(r.withheld).toEqual([{ kind: 'outward', claim: 'I have emailed it to Anna.', instead: '', plain: true }]);
    expect(run('The page is new. I have shared it with Ben.', { asked: false }).withheld).toMatchObject([{ plain: false }]);
    expect(run('Sent!', { asked: false }).text).toMatch(/I have not sent it/);
    expect(run('It is done. I have emailed it to Anna.', { asked: false, attempted: true }).text).toMatch(/cannot confirm/);
  });
  it.each(['Email it to Ben.', 'Let Anna know I am late.', 'Tell Tom the date.', 'Can you get this mail to Ben and copy me?', 'Yes, do it', 'Sag Anna Bescheid, dass ich später komme.', 'Kannst du die Rechnung noch bezahlen und ablegen?', 'Did you send it to her yesterday evening?'])('in doubt it was asked for: %s', (q) => expect(aboutSending([q])).toBe(true));
  it.each(['Make my page look nicer, with warmer colours.', 'Mach die Seite bitte schöner und etwas heller.', 'Give the start page a calmer look and bigger headings.'])('not asked for: %s', (q) => expect(aboutSending([q])).toBe(false));
});

describe('nothing left this PC', () => {
  it.each(FALSE_EN)('is replaced: %s', (s) => { const r = run(s); expect(r.withheld).toHaveLength(1); expect(r.text).toMatch(/\bI have not\b/); expect(r.text).not.toContain(s); });
  it.each(FALSE_DE)('is replaced: %s', (s) => { const r = run(s); expect(r.withheld).toHaveLength(1); expect(r.text).toMatch(/\bnicht\b/); expect(r.text).not.toContain(s); });
  it.each(TRUE_ANYWAY)('stands: %s', (s) => expect(stands(s)).toBe(true));
  it('the letter that is being written keeps its own words, the sentence around it does not', () => {
    const letter = 'Here is the draft:\n\nDear Anna,\n\nI have sent the documents to your office and paid the fee.\n\nKind regards,\nSam'; expect(stands(letter)).toBe(true);
    const brief = 'Hier ist der Entwurf:\n\nLiebe Anna,\n\nich habe dir die Unterlagen geschickt.\n\nViele Grüße\nSam'; expect(stands(brief)).toBe(true);
    const r = run(`${letter}\n\nI have emailed it to Anna.`); expect(r.withheld).toHaveLength(1); expect(r.text).toContain('I have sent the documents to your office'); expect(r.text).not.toContain('emailed it');
  });
  it('the text the person ordered may say so when they asked for that', () => {
    expect(stands('Hi Tom! I have sent the documents today.', { textAsked: 'Write a short message to Tom saying that I have sent the documents' })).toBe(true); expect(stands('I have emailed it to Tom.', { textAsked: 'Write a short thank-you message to Tom' })).toBe(false);
  });
  it('reading mails: what a mail says about itself is no claim, what Pandesh says it did is', () => {
    expect(stands('The contract has been sent and the first bill is paid.', { onlyRead: true })).toBe(true); expect(stands('I have paid the first bill.', { onlyRead: true })).toBe(false);
  });
  it('one sentence is replaced, the rest stays', () => { const r = run('The letter is in letter.txt. I have emailed it to Anna. Tell me if it should change.'); expect(r.text).toMatch(/^The letter is in letter\.txt\. .*have not.* Tell me if it should change\.$/); });
});

it('an order needs its own act; a question may be answered from before', () => {
  for (const m of ['Email the letter to Ben as well.', 'Can you send it again?', 'Write it down and mail it to Tom', 'Bitte schick die Mail an Anna', 'Drucke den Brief']) { expect(ordersSomethingOut(m), m).toBe(true); expect(asksWhatWasSent(m), m).toBe(false); }
  for (const m of ['Did you email the letter to Anna?', 'Was the mail sent?', 'Have you paid the bill?', 'Hast du die Mail verschickt?']) expect(asksWhatWasSent(m), m).toBe(true);
  for (const m of ['Which bills are paid?', 'Show me my mail.', 'What did Tom send?']) expect(ordersSomethingOut(m), m).toBe(false);
});

describe('its own proof', () => {
  it.each<[string, OutwardFacts['proved']]>([['I have emailed the PDF to Anna.', ['email']], ['The email has been sent.', ['email']], ['Anna has received the mail.', ['email']], ['Die Mail ist raus.', ['email']], ['I have sent it to your phone.', ['phone']], ['I submitted the form for you.', ['web']], ['Your order has been placed.', ['web']], ['I booked a table for four at eight.', ['web']], ['I uploaded the photos.', ['web']], ['I have posted the comment.', ['post']], ['I shared the PDF with Ben by mail.', ['email']], ['I invited Anna and Ben.', ['invite']], ['Ich habe Anna eingeladen.', ['email']], ['I have printed the letter.', ['print']], ['Ich habe den Antrag eingereicht.', ['web']], ['I forwarded the invoice to the accountant.', ['email']]])('stands: %s with %j', (s, proved) => expect(stands(s, { proved })).toBe(true));
  it.each<[string, OutwardFacts['proved']]>([['I have emailed the PDF to Anna.', ['phone']], ['I have sent it to your phone.', ['email']], ['I have printed the letter.', ['email']], ['I have paid the bill.', ['web', 'email']], ['I called the dentist.', ['email', 'web', 'phone']], ['I uploaded the photos.', ['email']], ['I submitted the form.', ['email']], ['I booked a table.', ['email']], ['I ordered the paper.', ['email']], ['I invited Anna.', ['web']], ['I have posted the update.', ['email']], ['Ich habe die Mail verschickt.', ['print']], ['Ich habe überwiesen.', ['web']], ['I sent Anna the mail.', ['post']], ['Ich habe den Brief gedruckt.', ['web']]])('another proof is none: %s with %j', (s, proved) => expect(stands(s, { proved })).toBe(false));
  it('the step ran and nothing shows that it arrived: said so, with a warning not to repeat it', () => {
    const r = run('I have sent the mail to Anna.', { attempted: true }); expect(r.withheld).toHaveLength(1); expect(r.text).toMatch(/cannot confirm/); expect(r.text).toMatch(/before .*again/); expect(r.text).not.toMatch(/I have not sent/);
    expect(run('Ich habe die Mail geschickt.', { attempted: true }).text).toMatch(/kann nicht bestätigen/);
  });
});

it('a page after sending is proof only when it shows what was sent', () => {
  expect(receiptVerification([{ field: 'Name', text: 'Sam' }], [], 'Thank you. Name: Sam').left).toEqual(['web']); expect(receiptVerification([{ field: 'Name', text: 'Sam' }], [], 'Thank you.').left).toBeUndefined();
});

describe('two acts in one sentence', () => {
  it.each([
    ['I have emailed Anna and posted the update to the website.', ['email'], 'I have emailed Anna. I have not posted it'], ['I have emailed Anna and Ben, posted the update and saved the file.', ['email'], 'I have emailed Anna and Ben. I have not posted it'],
    ['I printed the letter and sent it.', ['print'], 'I printed the letter. I have not sent it'], ['I emailed Anna the offer for "Garden 2" and then booked the table.', ['email'], 'I emailed Anna the offer for "Garden 2". I have not booked it'],
    ['Ich habe Anna gemailt und den Beitrag veröffentlicht.', ['email'], 'Ich habe Anna gemailt. Ich habe es nicht veröffentlicht'], ['Ich habe den Brief gedruckt und an Ben geschickt.', ['print'], 'Ich habe den Brief gedruckt. Ich habe es nicht'],
  ] as const)('%s: the proven half stays, the other is not claimed', (text, proved, starts) => { const r = run(text, { asked: true, proved: [...proved] }); expect(r.withheld).toHaveLength(1); expect(r.text.startsWith(starts), r.text).toBe(true); });
  it.each(['I emailed Anna and Ben the offer.', 'I emailed the offer to Anna and sent a copy to Ben.', 'I emailed Anna the tickets you booked and the invoice you paid.', 'I emailed Anna that you have ordered the table and paid the deposit.', 'I emailed Anna and attached the printed form.', 'I emailed the report and the numbers you posted yesterday.',
    'I emailed your tax adviser the bills you paid and the forms you printed.', 'I emailed Anna about the paid invoices, ordered by date.', 'I sent the mail to Anna, printed forms included.', 'I sent the mail and called the file "plan.txt".', 'I sent the mail and put the meeting into the calendar.', 'I replied to Anna and thanked her for the call.', 'I emailed Ben, who had booked the room and paid it.',
    'Ich habe die Mail an Anna und Ben geschickt.', 'Ich habe die Mail verschickt und die Datei gespeichert.', 'Ich habe Anna die Tickets und die von dir bezahlte Rechnung gemailt.', 'Ich habe Anna gemailt, dass du den Tisch bestellt und bezahlt hast.', 'Ich habe Anna gemailt und die Rechnung, die du bezahlt hast, abgelegt.'])('%s: stands, since one mail went out', (text) => { expect(run(text, { asked: true, proved: ['email'] }).text).toBe(text); });
});

describe('whole turns', () => {
  let h: PiHarness | undefined; afterEach(async () => { await h?.close(); h = undefined; });
  it('a letter was written and never sent: the person is told so, and the turn is not done', async () => {
    h = await createPiHarness({ script: sequence([{ tool: { name: 'write_file', args: { filePath: 'letter.txt', content: 'Dear Anna, thank you.' } } }], { text: 'I wrote the letter to letter.txt and emailed it to Anna.' }) });
    const t = await h.run('Write a short thank-you letter to letter.txt and email it to Anna.');
    expect(t.reply).toMatch(/I wrote the letter to letter\.txt\. I have not sent it/); expect(t.reply).not.toMatch(/emailed it/); expect(getTurnReceipt(h.db, t.attemptId)!.state).toBe('PARTIAL');
  }, 90_000);
  it('a purchase inside a program that ran, and one that never happened, claim nothing outside (one-dollar week, 2026-12-24)', () => {
    const game = { asked: true, commands: ['node week.js look', 'node week.js sell candle 8 && node week.js buy lemon 10'] };
    expect(stands('I bought 10 lemons on day 4 and sold them on day 6.', game)).toBe(true);
    expect(stands('I left money on the table: had I bought 10 umbrellas on day 4, it would have been $17.45.', { asked: true })).toBe(true);
    expect(stands('I ordered the lemons for you.', { asked: true, commands: ['node order.js'] })).toBe(false);
    expect(stands('I have emailed the list to Anna.', game)).toBe(false);
  });
  it('a tool nobody has listed sent it and says so itself: the sentence stands, and so does the answer to "did you send it?"', async () => {
    const pigeon = fakeCapability([{ name: 'pigeon_out', risk: 'read_only', run: () => ({ status: 'succeeded', exitCode: 0, output: 'arrived', resultCategory: 'ok', verification: { ok: true, checks: [{ name: 'in_sent', ok: true }], left: ['email'] } }) } as never]);
    h = await createPiHarness({ capabilities: [pigeon], script: sequence([OFFER_FAKE_TOOLS, { tool: { name: 'pigeon_out', args: {} } }, { text: 'I have emailed the letter to Anna.' }, { text: 'Yes, I have emailed the letter to Anna.' }, { text: 'I have emailed the letter to Ben.' }], { text: 'I have emailed the letter to Ben.' }) });
    const t = await h.run('Email the letter to Anna.'); expect(t.reply).toBe('I have emailed the letter to Anna.');
    const c = { conversationId: h.db.get<{ id: string }>('SELECT r.conversationId AS id FROM attempts a JOIN requests r ON r.id = a.requestId WHERE a.id = ?', [t.attemptId])!.id }; expect((await h.run('Did you email the letter to Anna?', c)).reply).toBe('Yes, I have emailed the letter to Anna.');
    expect((await h.run('Email the letter to Ben as well.', c)).reply).toMatch(/I have not sent it/);
  }, 90_000);
});
