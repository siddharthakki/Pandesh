import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_SELECTION_REFS, MAX_SELECTION_TEXT, isSafeWindowsPath, parseCapture, selectionPrefix, type SelectionRef } from '../shared/selectionRef';

const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const source = { app: 'explorer', pid: 4242, windowTitle: 'Reports' };
const file = (p: string, extra: Record<string, unknown> = {}) => ({ kind: 'file', id: p, source, meta: { size: 120, modifiedAt: '2026-12-18T10:20:30.123Z' }, ...extra });
const text = (t: string) => ({ kind: 'text', id: sha(t), source: { app: 'WINWORD', pid: 7, windowTitle: 'Doc' }, text: t, fingerprint: sha(t), meta: {} });

describe('parseCapture', () => {
  it('keeps a valid file, folder and text ref with the shape the wand needs', () => {
    const refs = parseCapture([file('C:\\Users\\me\\Docs\\a.docx'), { kind: 'folder', id: 'C:\\Users\\me\\Docs', source, meta: { modifiedAt: '2026-12-18T10:20:30Z' } }, text('hello world')]);
    expect(refs.map((r) => r.kind)).toEqual(['file', 'folder', 'text']);
    expect(refs[0]).toMatchObject({ id: 'C:\\Users\\me\\Docs\\a.docx', name: 'a.docx', accessScope: 'read', meta: { size: 120, modifiedAt: '2026-12-18T10:20:30.123Z' }, fingerprint: '120:2026-12-18T10:20:30.123Z' });
    expect(refs[1]).toMatchObject({ name: 'Docs', meta: { modifiedAt: '2026-12-18T10:20:30.000Z' } });
    expect(refs[1].meta.size).toBeUndefined();
    expect(refs[2]).toMatchObject({ id: sha('hello world'), fingerprint: sha('hello world'), text: 'hello world', meta: { chars: 11 } });
  });

  it('takes a JSON string, an array or { refs } and never throws on junk', () => {
    const one = [file('C:\\a.txt')];
    expect(parseCapture(JSON.stringify(one))).toHaveLength(1);
    expect(parseCapture({ refs: one })).toHaveLength(1);
    for (const junk of ['', '{not json', 'null', '7', null, undefined, 5, {}, { refs: 'x' }, [null, 1, 'x', []]]) expect(parseCapture(junk as unknown)).toEqual([]);
  });

  it('keeps at most 8 refs and drops duplicates', () => {
    const many = Array.from({ length: 20 }, (_, i) => file(`C:\\docs\\f${i}.txt`));
    const refs = parseCapture(many);
    expect(refs).toHaveLength(MAX_SELECTION_REFS);
    expect(refs.map((r) => r.name)).toEqual(Array.from({ length: 8 }, (_, i) => `f${i}.txt`));
    expect(parseCapture([file('C:\\a.txt'), file('C:\\a.txt')])).toHaveLength(1);
  });

  it('cuts text to 8000 characters, says so, and hashes what it kept', () => {
    const big = 'x'.repeat(MAX_SELECTION_TEXT + 500);
    const [r] = parseCapture([{ kind: 'text', source, text: big, meta: {} }], { hash: sha });
    expect(r.text).toHaveLength(MAX_SELECTION_TEXT);
    expect(r.meta).toMatchObject({ chars: MAX_SELECTION_TEXT + 500, truncated: true });
    expect(r.id).toBe(sha('x'.repeat(MAX_SELECTION_TEXT)));
    expect(r.fingerprint).toBe(r.id);
    const [exact] = parseCapture([text('y'.repeat(MAX_SELECTION_TEXT))]);
    expect(exact.meta.truncated).toBeUndefined();
  });

  it('without a hasher a text ref must carry a matching sha256; with one it is recomputed and a claimed id is ignored', () => {
    expect(parseCapture([{ ...text('abc'), id: 'nothex', fingerprint: 'nothex' }])).toEqual([]);
    expect(parseCapture([{ ...text('abc'), fingerprint: sha('other') }])).toEqual([]);
    const [r] = parseCapture([{ ...text('abc'), id: 'C:\\evil', fingerprint: 'x' }], { hash: sha });
    expect(r.id).toBe(sha('abc'));
    expect(parseCapture([text('   \n\t ')])).toEqual([]);
  });

  it('drops paths that are not absolute Windows drive paths, or that climb with ..', () => {
    const bad = ['', 'a.txt', '..\\a.txt', 'C:a.txt', 'C:/a.txt', '/etc/passwd', '\\\\server\\share\\a.txt', '\\\\?\\C:\\a.txt', 'C:\\a\\..\\b.txt', 'C:\\..\\b.txt', 'C:\\a\\.\\b.txt', 'C:\\a\\b?.txt', 'C:\\a\\b|c.txt', 'C:\\a\\b\u0000c.txt', `C:\\${'x'.repeat(600)}`, 'C:\\a:stream'];
    for (const p of bad) { expect(isSafeWindowsPath(p), p).toBe(false); expect(parseCapture([file(p)]), p).toEqual([]); }
    for (const p of ['C:\\', 'C:\\a.txt', 'd:\\My Docs\\Q4 report (final).xlsx', 'C:\\a\\b\\']) expect(isSafeWindowsPath(p), p).toBe(true);
    expect(isSafeWindowsPath(5)).toBe(false);
  });

  it('drops refs with a bad kind, no source app, or a bad pid; strips control characters from the source', () => {
    expect(parseCapture([{ ...file('C:\\a.txt'), kind: 'script' }])).toEqual([]);
    expect(parseCapture([{ ...file('C:\\a.txt'), source: { app: '', pid: 1, windowTitle: '' } }])).toEqual([]);
    expect(parseCapture([{ ...file('C:\\a.txt'), source: { app: 'x', pid: -3, windowTitle: '' } }])).toEqual([]);
    expect(parseCapture([{ ...file('C:\\a.txt'), source: { app: 'x', pid: 1.5, windowTitle: '' } }])).toEqual([]);
    expect(parseCapture([{ ...file('C:\\a.txt'), source: { app: 'x', pid: 1 } }])[0].source.windowTitle).toBe('');
    const [r] = parseCapture([{ ...file('C:\\a.txt'), source: { app: 'ex\nplorer', pid: 1, windowTitle: 'a'.repeat(500) } }]);
    expect(r.source.app).toBe('ex plorer'); expect(r.source.windowTitle).toHaveLength(200);
  });

  it('ignores a claimed name, size and fingerprint it cannot trust', () => {
    const [r] = parseCapture([{ ...file('C:\\docs\\real.txt'), name: '../../evil', fingerprint: 'forged', meta: { size: -5, modifiedAt: 'not a date' } }]);
    expect(r.name).toBe('real.txt'); expect(r.meta).toEqual({}); expect(r.fingerprint).toBe('0:');
  });
});

describe('selectionPrefix', () => {
  it('quotes selected text with its app and window, lists folders, and names attached files', () => {
    const refs = parseCapture([text('line one\nline two'), { kind: 'folder', id: 'C:\\Work', source, meta: {} }, file('C:\\Work\\a.docx')]) as SelectionRef[];
    const p = selectionPrefix(refs, ['a.docx'], ['b.docx: changed since you selected it']);
    expect(p).toContain('Selected text from WINWORD (Doc):\n> line one\n> line two');
    expect(p).toContain('Selected folder (listed, not attached): C:\\Work');
    expect(p).toContain('Selected file (attached to this message, contents included; no need to open it): a.docx');
    expect(p).toContain('Not attached: b.docx: changed since you selected it');
    expect(selectionPrefix([])).toBe('');
  });
});
