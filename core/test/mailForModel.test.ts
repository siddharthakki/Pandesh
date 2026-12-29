import { describe, expect, it } from 'vitest';
import { mailForModel, webMailText } from '../runtime/connectors/mailForModel';
import { summarizeGmailThread } from '../runtime/connectors/gmailMime';

const b64 = (t: string) => Buffer.from(t, 'utf8').toString('base64url');
const part = (mimeType: string, t: string) => ({ mimeType, body: { data: b64(t), size: t.length } });
const mail = (id: string, parts: unknown[]) => ({ id, threadId: 't1', internalDate: String(Date.UTC(2026, 10, 3, 9)), snippet: 'Hello', labelIds: ['INBOX'], payload: { mimeType: 'multipart/alternative', headers: [{ name: 'Subject', value: 'Your booking' }, { name: 'From', value: 'Shop <a@example.com>' }, { name: 'To', value: 'b@example.com' }], parts } });
const view = (...m: unknown[]) => JSON.parse(mailForModel(JSON.stringify({ threadId: 't1', link: 'x', messages: summarizeGmailThread({ messages: m } as never, 'UTC') })));
const STYLE = '<html><head><title>x</title></head><style>' + '.a{color:red}'.repeat(3000) + '</style>';

describe('what the model reads of a mail', () => {
  it('the plain words once, no web code', () => {
    const plain = 'Dear customer, your order B-1 of 12.50 euro has been sent today and arrives on Friday. '.repeat(3);
    const out = view(mail('m1', [part('text/plain', plain), part('text/html', STYLE + '<p>' + plain + '</p>')]));
    expect(out.messages[0].text).toBe(plain.trim()); expect(JSON.stringify(out)).not.toMatch(/color:red|<p>|bodyHtml|htmlText/); expect(JSON.stringify(out).length).toBeLessThan(700);
    expect(out.messages[0]).toMatchObject({ id: 'm1', subject: 'Your booking', from: 'Shop <a@example.com>' }); expect(out.messages[0].receivedLocal).toContain('Nov 2026');
  });
  it('a mail that is only a web page keeps its words behind a long style sheet, and its links', () => {
    const out = view(mail('m1', [part('text/html', STYLE + '<table><tr><td>Flight</td><td>LH&nbsp;123</td></tr><tr><td>Gate&#58; A&amp;B</td></tr></table><a class="b" href="https://example.com/in?a=1&amp;b=2"><b>Check in online</b></a><a href="https://example.com/' + 'x'.repeat(900) + '">Long</a>')]));
    expect(out.messages[0].text).toBe('Flight LH 123\nGate: A&B\nCheck in online Long'); expect(out.messages[0].links).toEqual([{ text: 'Check in online', url: 'https://example.com/in?a=1&b=2' }]); expect(out.messages[0].textTruncated).toBeUndefined();
  });
  it('a plain part that only points to the web page gives way to it', () => {
    const out = view(mail('m1', [part('text/plain', 'Open this mail in your browser to see it, thank you.'), part('text/html', '<p>' + 'The appointment is on 12 November at 10:30 in room 4. '.repeat(5) + '</p>')]));
    expect(out.messages[0].text).toContain('room 4');
  });
  it('quoted earlier messages are not read twice; a first message keeps its quotes', () => {
    const quoted = 'Yes, Friday is fine.\n\nOn Mon, 2 Nov 2026 at 09:00, A <a@example.com> wrote:\n' + '> an old line\n'.repeat(9);
    const out = view(mail('m1', [part('text/plain', quoted)]), mail('m2', [part('text/plain', quoted)]));
    expect(out.messages[0].text).toContain('> an old line'); expect(out.messages[1].text).toBe('Yes, Friday is fine.\n[the quoted earlier messages are left out here]');
  });
  it('a search result loses what repeats and what nobody sees', () => {
    const row = { id: 'a1', threadId: 'a1', subject: 'S', from: 'F', date: 'Tue, 3 Nov 2026 09:00:00 +0000', receivedAt: '2026-11-03T09:00:00.000Z', receivedLocal: 'Tue, 03 Nov 2026, 10:00', snippet: 'It&#39;s ready \u034f \u200c \u00a0\u034f \u200c &zwnj; now', labels: ['INBOX', 'Label_12'] };
    const out = JSON.parse(mailForModel(JSON.stringify({ results: [row, { ...row, id: 'a2' }], counts: { matched: 2 }, note: 'n' })));
    expect(out.results[0]).toEqual({ id: 'a1', subject: 'S', from: 'F', receivedLocal: row.receivedLocal, snippet: "It's ready now", labels: ['INBOX'] }); expect(out.results[1].threadId).toBe('a1'); expect(out.counts).toEqual({ matched: 2 });
  });
  it('anything else stays as it is, and hostile web code costs no time', () => {
    for (const s of ['NOT DONE: x', '{"a":1}', '[1]', 'null']) expect(mailForModel(s)).toBe(s);
    const t = Date.now(); for (const s of ['<', '<!--', '<style>', '<a href="https://e.com/', '&#', '<a ', '</p', '<head>']) webMailText(s.repeat(100_000)); view(mail('m1', [part('text/html', '<a href="https://e.com/a'.repeat(20_000))])); expect(Date.now() - t).toBeLessThan(4000);
  });
});
