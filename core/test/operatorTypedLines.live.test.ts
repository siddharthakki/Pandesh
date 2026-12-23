/**
 * Live (isolated desktop only): text in a real Notepad++ window. Typing keeps its line breaks although the word list is open
 * (2026-12-23: "potato" + Enter became "pastaq"), text is changed by what is meant with the file's own line endings, and a
 * document is not saved over another file. Needs PANDESH_LIVE_WORKSPACE (a test folder).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CuaDriverClient, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';

const bin = resolveCuaDriverBin();
const ws = process.env.PANDESH_LIVE_WORKSPACE ?? '';
const live = process.env.CU_ISOLATED_DESKTOP === '1' && process.platform === 'win32' && bin !== null && !!ws;

describe.skipIf(!live)('live: text in Notepad++ through the operator', () => {
  const driver = new CuaDriverClient(bin!);
  const a = createOperatorCapabilityAdapter({ driver, dataDir: ws, lastAsked: () => 'Work on the files.' } as never);
  afterAll(() => driver.stop());
  const act = async (...steps: unknown[]) => {
    const r = await a.run({ id: 's', name: 'operate_send', arguments: { app: 'notepad++', steps, summary: 'x' } } as never, { cwd: ws, correlationId: 'live-lines' } as never);
    console.log(`[lines] ${JSON.stringify(steps).slice(0, 160)} -> ${r.status} ${JSON.stringify(r.output.split('What the window')[0].slice(0, 700))}`);
    return r;
  };
  const save = { action: 'hotkey', keys: ['ctrl', 's'] };
  const make = (name: string, text: string) => { const f = path.join(ws, name); fs.writeFileSync(f, text); return f; };
  const read = (f: string) => fs.readFileSync(f, 'utf8');

  it('typed lines stay lines, behind words the editor knows', async () => {
    const f = make('typed.txt', 'potato pasta price\n');
    expect((await a.run({ id: 'o', name: 'operate_open_app', arguments: { app: 'notepad++' } } as never, { cwd: ws, correlationId: 'live-lines' } as never)).status).toBe('succeeded');
    expect((await act({ action: 'open_file', text: f }, { action: 'type', text: 'Monday: po\nTuesday: pa\n  indented pri\nend\n' }, save)).status).toBe('succeeded');
    expect(read(f).replace(/\r\n/g, '\n')).toBe('Monday: po\nTuesday: pa\n  indented pri\nend\npotato pasta price\n');
  }, 90_000);

  for (const [name, eol] of [['lf.txt', '\n'], ['crlf.txt', '\r\n']]) it(`text is changed by what is meant, ${name}`, async () => {
    const f = make(name, ['Mia 0170 1111', 'Jonas 0170 2222', 'Größe: 5 €', ''].join(eol));
    const r = await act({ action: 'open_file', text: f }, { action: 'replace_text', find: '0170 2222', text: '0151 9876' }, { action: 'insert_text', after: 'Jonas 0151 9876', text: '\nLena 0160 3333' }, { action: 'append_text', text: 'Müller 0171 4444' }, save);
    expect(r.status, r.output).toBe('succeeded');
    expect(read(f)).toBe(['Mia 0170 1111', 'Jonas 0151 9876', 'Lena 0160 3333', 'Größe: 5 €', 'Müller 0171 4444', ''].join(eol));
  }, 90_000);

  it('replaces every whole word, and refuses one that is there twice', async () => {
    const f = make('menu.txt', 'rice, price\nRice and rice\n');
    const no = await act({ action: 'open_file', text: f }, { action: 'replace_text', find: 'rice', text: 'pasta' });
    expect(no.status).toBe('failed'); expect(no.output).toMatch(/is there \d times/);
    expect((await act({ action: 'replace_text', find: 'rice', text: 'pasta', all: true, whole_word: true }, save)).status).toBe('succeeded');
    expect(read(f)).toMatch(/^pasta, price\r?\n(?:Rice|pasta) and pasta\r?\n$/);
  }, 60_000);

  it('a new document is not saved over a file that is there', async () => {
    const f = make('payments.txt', 'Rent: 900.00 EUR\n');
    expect((await act({ action: 'hotkey', keys: ['ctrl', 'n'] }, { action: 'type', text: 'Invoice 2217' })).status).toBe('succeeded');
    const r = await act({ action: 'save_as', text: f });
    expect(r.status).toBe('failed'); expect(r.output).toMatch(/throw away what it holds/);
    expect(read(f)).toBe('Rent: 900.00 EUR\n');
    expect((await act({ action: 'save_as', text: path.join(ws, 'invoice.txt') })).status).toBe('succeeded');
    expect(read(path.join(ws, 'invoice.txt'))).toBe('Invoice 2217');
  }, 60_000);
});
