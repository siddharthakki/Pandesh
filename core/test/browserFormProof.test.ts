/**
 * The booking of 23 Dec 2026: four fields typed, then a click on the word "Name". Nothing was sent, and the turn said "verified",
 * because the values still stood in the form. The page here behaves like that one, copies of the field values as text included.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createOperatorCapabilityAdapter } from '../runtime/operatorCapability';
import { onlyText, pageLines, reactionTo, type PageElement } from '../runtime/browserPage';

type Does = 'nothing' | 'receipt' | 'answers' | 'answers late' | 'empties' | 'complains';
const FIELDS = ['Name', 'People', 'Date', 'Note'];
function booking(does: Does) {
  const url = 'http://127.0.0.1:8765/'; const tabs: Array<{ tab_id: string; url: string; title: string }> = [];
  const form: Record<string, string> = Object.fromEntries(FIELDS.map((f) => [f, ''])); let state: 'form' | 'receipt' = 'form'; let said = ''; let late = 0; let snap = 0; const presses: string[] = []; const calls: string[] = [];
  const ok = (structured: Record<string, unknown>, text = '') => ({ text, structured, isError: false });
  return { presses, calls, launch: () => { tabs.push({ tab_id: 'T1', url, title: 'Table booking' }); }, stop: () => undefined, call: async (name: string, args: Record<string, unknown>) => {
    calls.push(name);
    if (name === 'list_windows') return ok({ windows: tabs.length ? [{ window_id: 9, pid: 99, title: 'Table booking - Google Chrome' }, { window_id: 9, pid: 99, title: 'Table booking - Microsoft\u200b Edge' }].slice(0, 1) : [] });
    if (name === 'get_browser_state') {
      if (!args.snapshot_format) return ok({ target_id: 'TG', tabs, url: tabs[0]?.url, title: tabs[0]?.title });
      const p = `p${++snap}`; if (late && !--late) said = 'Thank you, booked for Mia Berg, 4 people, 2027-02-14, window seat';
      let n = 0; const el = (role: string, nm: string, value?: string, actions?: string[]) => ({ ref: `${p}:${n++}`, role, name: nm, ...(value === undefined ? {} : { value }), ...(actions ? { actions } : {}) });
      let elements = state === 'receipt' ? [el('heading', 'Thank you, this has arrived'), ...FIELDS.map((f) => el('statictext', `${f}: ${form[f]}`))]
        : [...FIELDS.map((f) => el('textbox', f, form[f], ['click', 'type'])), ...FIELDS.map((f) => el('statictext', f)), ...FIELDS.filter((f) => form[f]).map((f) => el('statictext', form[f])), el('button', 'Book table', undefined, ['click']), ...(said ? [el('statictext', said)] : [])];
      // As the driver does it: only what fits the query, the button left out.
      if (args.query) { const w = String(args.query).toLowerCase().split(/[\s,]+/); elements = elements.filter((e) => w.some((x) => e.name.toLowerCase().includes(x))); }
      return ok({ status: 'ok', url: tabs[0].url, elements }, `semantic snapshot ${p} of ${url}`);
    }
    if (name === 'browser_type') { form[FIELDS[Number(String(args.ref).split(':')[1])]] = String(args.text); return ok({ status: 'ok' }); }
    if (name === 'browser_click') {
      if (args.routine) return { text: 'this button sends the form that was filled in. Nothing was clicked', structured: { status: 'refused' }, isError: true };
      presses.push(String(args.ref));
      if (does === 'receipt') { state = 'receipt'; tabs[0].url = `${url}book`; }
      if (does === 'answers') said = 'Thank you, booked for Mia Berg, 4 people, 2027-02-14, window seat';
      if (does === 'answers late') late = 3;
      if (does === 'empties') for (const f of FIELDS) form[f] = '';
      if (does === 'complains') said = 'Date is required in the form DD.MM.YYYY';
      return ok({ status: 'ok' });
    }
    return ok({});
  } };
}
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].some((p) => fs.existsSync(p));
const TYPE = [['Name', 'Mia Berg'], ['People', '4'], ['Date', '2027-02-14'], ['Note', 'window seat']].map(([, text], i) => ({ action: 'type', ref: `p1:${i}`, text }));

describe.skipIf(!chrome || !!process.env.PANDESH_OPERATOR_CHROME_PROFILE)('a form is sent only when the page shows it', () => {
  const open = async (does: Does) => {
    const d = booking(does); const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-form-')); dirs.push(ws);
    const a = createOperatorCapabilityAdapter({ driver: d as never, dataDir: ws, launchChrome: d.launch, chromePids: () => [99] });
    const run = (name: string, args: Record<string, unknown>) => a.run({ id: name, name, arguments: args } as never, { cwd: ws, correlationId: 'book' } as never);
    expect((await run('operate_browser_open', { url: 'http://127.0.0.1:8765/' })).status).toBe('succeeded');
    return { d, run, read: async (query?: string) => (await run('operate_browser_read', query ? { query } : {})).output, send: (...last: unknown[]) => run('operate_browser_send', { steps: [...TYPE, ...last], summary: 'Book the table' }) };
  };
  it('a click on the word "Name" is refused with the button that is there, before anything is typed', async () => {
    const b = await open('nothing'); await b.read(); const r = await b.send({ action: 'click', ref: 'p1:4' });
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/"Name" is only text on the page \(statictext\).*p1:8 "Book table"/); expect(b.d.presses).toEqual([]); expect(b.d.calls).not.toContain('browser_type');
  });
  it('a filled form is sent only with a card, whatever the button is called; "p8" is p1:8', async () => {
    const b = await open('receipt'); await b.read(); const steps = [...TYPE, { action: 'click', ref: 'p8' }];
    const act = await b.run('operate_browser_act', { steps }); expect(act.resultCategory).toBe('operator_use_send'); expect(act.output).toMatch(/"Book table" sends the form: call operate_browser_send/); expect(b.d.presses).toEqual([]);
    const r = await b.run('operate_browser_send', { steps: [...TYPE, { action: 'click', name: 'Book table' }], summary: 'Book' }); expect(r.status, r.output).toBe('succeeded'); expect(b.d.presses).toHaveLength(1);
  }, 20_000);
  it('the missing click alone is enough when the form was filled in the call before', async () => {
    const b = await open('receipt'); await b.read(); expect((await b.run('operate_browser_act', { steps: TYPE })).status).toBe('succeeded');
    const r = await b.run('operate_browser_send', { steps: [{ action: 'click', ref: 'p1:8' }], summary: 'Book' }); expect(r.status, r.output).toBe('succeeded'); expect(r.verification?.coversObjective).toBe(true);
    const empty = await open('receipt'); await empty.read(); const no = await empty.run('operate_browser_send', { steps: [{ action: 'click', ref: 'p1:8' }], summary: 'Book' }); expect(no.output).toMatch(/NOT sent: every field on the page is still empty/); expect(empty.d.presses).toEqual([]);
  }, 20_000);
  it('a button that does nothing: clicked, not sent, never verified', async () => {
    const b = await open('nothing'); await b.read(); const r = await b.send({ action: 'click', name: 'Book table' });
    expect(b.d.presses).toHaveLength(1); expect(r.status).toBe('failed'); expect(r.verification).toMatchObject({ ok: false });
    expect(r.output).toMatch(/nothing on the page changed, and the form still holds its values: it was not sent/); expect(r.output).not.toMatch(/checked|the page shows/);
  }, 20_000);
  it('a page that says what is wrong did not take it', async () => {
    const b = await open('complains'); await b.read(); const r = await b.send({ action: 'click', name: 'Book table' });
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/the page did not take it: "Date is required in the form DD\.MM\.YYYY"/);
  }, 20_000);
  it.each([['receipt', /sent: the page is now http:\/\/127\.0\.0\.1:8765\/book; the page shows Name "Mia Berg"/], ['answers', /sent: new on the page: "Thank you, booked for Mia Berg/], ['answers late', /sent: new on the page: "Thank you/]] as const)('sent: the page %s', async (does, says) => {
    const b = await open(does); await b.read(); const r = await b.send({ action: 'click', name: 'Book table' });
    expect(r.status, r.output).toBe('succeeded'); expect(r.output).toMatch(says); expect(r.verification?.coversObjective).toBe(true); expect(b.d.presses).toHaveLength(1);
  }, 20_000);
  it('an emptied form is sent, but what arrived nobody can see', async () => {
    const b = await open('empties'); await b.read(); const r = await b.send({ action: 'click', name: 'Book table' });
    expect(r.status).toBe('succeeded'); expect(r.verification?.coversObjective).toBe(false); expect(r.output).toMatch(/WAS sent once \(the form is empty again\)/);
  }, 20_000);
  it('a reading of a form always names its button, and a question that fits nothing gives the page', async () => {
    const b = await open('nothing');
    expect(await b.read('name, people, date, note')).toMatch(/textbox "Name"[\s\S]*button "Book table"/);
    const none = await b.read('form fields'); expect(none).toMatch(/nothing on the page fits "form fields"[\s\S]*textbox "Name"[\s\S]*button "Book table"/);
  });
});

describe('what a page shows', () => {
  const e = (role: string, name: string, value = '', more: Partial<PageElement> = {}): PageElement => ({ ref: `p1:${name}`, role, name, value, href: '', actions: [], states: '', ...more });
  const form = [e('textbox', 'Name', 'Mia Berg'), e('statictext', 'Name'), e('statictext', 'Mia Berg'), e('button', 'Send')]; const at = (elements: PageElement[], url = 'http://x/') => ({ url, elements });
  it('what stands in a field, and its copy as text, prove nothing', () => {
    expect(reactionTo(at(form), at(form)).proof).toBeNull();
    expect(reactionTo(at([e('textbox', 'Name', 'Mia Berg'), e('button', 'Send')]), at(form)).proof).toMatch(/"Name"/); // a new label is new
    expect(reactionTo(at(form.filter((x) => x.name !== 'Mia Berg')), at(form)).proof).toBeNull();
    expect(reactionTo(at(form), at(form, 'http://x/#top')).proof).toBeNull();
    expect(reactionTo(at(form), at([...form, e('statictext', 'Sending...')]))).toMatchObject({ proof: null, pending: true });
    expect(reactionTo(at(form), at([e('heading', 'Thanks')])).proof).toBe('the form is gone');
    expect(reactionTo(at(form), at([...form, e('statictext', 'Bitte geben Sie ein Datum an')], 'http://x/send'))).toMatchObject({ proof: null, complaint: '"Bitte geben Sie ein Datum an"' });
  });
  it('only words are refused, and only when there is a button', () => {
    expect(onlyText(e('statictext', 'Name'), form)).toMatch(/"Send"/); expect(onlyText(e('statictext', 'Name'), [form[0]])).toBeNull();
    expect(onlyText({ role: 'statictext', name: 'More', actions: ['click'] }, form)).toBeNull(); expect(onlyText(e('link', 'Name'), form)).toBeNull();
  });
  it('a page without a form is narrowed as asked', () => { expect(pageLines([e('heading', 'News'), e('link', 'Weather'), e('button', 'Menu')], 'weather')).toEqual(['[p1:Weather] link "Weather"']); });
});
