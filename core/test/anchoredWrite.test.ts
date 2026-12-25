import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { anchoredWriteContent, elidedRewrite, smallChange } from '../runtime/anchoredWrite';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anchored-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const file = (name: string, text: string | Buffer) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };

describe('a small change is told from a file written again', () => {
  const page = Array.from({ length: 200 }, (_, i) => `line ${i} of the page`).join('\n');
  it('one line of many is small; most of the text, or a short file, is not', () => {
    expect(smallChange(page, page.replace('line 90 of', 'line ninety of'))).toBe(true);
    expect(smallChange(page, `${page}\n<script>more</script>`)).toBe(true);
    expect(smallChange(page, page.replace(/line/g, 'row'))).toBe(false);
    expect(smallChange('x = 1', 'x = 2')).toBe(false);
  });
});

describe('U-13/H10: anchored write_file', () => {
  it('builds the whole new text from one exact anchor and keeps the rest', () => {
    const p = file('a.py', 'def a():\n    return 1\n\ndef b():\n    return 2\n');
    const r = anchoredWriteContent(p, '    return 2', '    return 3', 'a.py');
    expect(r).toEqual({ ok: true, content: 'def a():\n    return 1\n\ndef b():\n    return 3\n', matched: 'exact' });
  });

  it('matches a Windows file with \\r\\n line ends and keeps them', () => {
    const p = file('w.txt', 'one\r\ntwo\r\nthree\r\n');
    const r = anchoredWriteContent(p, 'two\nthree', 'TWO\nTHREE', 'w.txt');
    expect(r).toEqual({ ok: true, content: 'one\r\nTWO\r\nTHREE\r\n', matched: 'exact' });
  });

  it('refuses a missing, repeated or absent anchor and says why, with the file region when it missed', () => {
    const p = file('r.txt', 'x = 1\nx = 1\ny = 2\n');
    const twice = anchoredWriteContent(p, 'x = 1', 'x = 9', 'r.txt');
    expect(twice).toMatchObject({ ok: false, reason: 'anchor_ambiguous' });
    const missing = anchoredWriteContent(p, 'z = 3', 'z = 4', 'r.txt');
    expect(missing).toMatchObject({ ok: false, reason: 'anchor_not_found' });
    expect(anchoredWriteContent(path.join(dir, 'nope.txt'), 'a', 'b', 'nope.txt')).toMatchObject({ ok: false, reason: 'find on a missing file' });
    expect(anchoredWriteContent(p, 'y = 2', undefined, 'r.txt')).toMatchObject({ ok: false, reason: 'find without replace' });
    expect(anchoredWriteContent(p, 'y = 2', 'y = 2', 'r.txt')).toMatchObject({ ok: false, reason: 'the file already has this text' });
    expect(fs.readFileSync(p, 'utf8')).toBe('x = 1\nx = 1\ny = 2\n');
  });

  it('refuses a binary file and a folder', () => {
    const bin = file('b.bin', Buffer.from([1, 0, 2, 3]));
    expect(anchoredWriteContent(bin, 'a', 'b', 'b.bin')).toMatchObject({ ok: false, reason: 'not a text file' });
    expect(anchoredWriteContent(dir, 'a', 'b', 'dir')).toMatchObject({ ok: false, reason: 'the path is a folder' });
  });

  it('an empty replace removes the anchored text', () => {
    const p = file('d.txt', 'keep\nDROP ME\nkeep too\n');
    expect(anchoredWriteContent(p, 'DROP ME\n', '', 'd.txt')).toEqual({ ok: true, content: 'keep\nkeep too\n', matched: 'exact' });
  });
});

describe('U-13: a whole rewrite with a placeholder instead of the file text is refused', () => {
  const original = 'import os\n\ndef main():\n    print("a")\n    print("b")\n\nif __name__ == "__main__":\n    main()\n';
  it.each([
    '# ... rest of the code unchanged',
    '// ... existing code ...',
    '# rest of the file stays the same ...',
    '<!-- ... remaining sections unchanged ... -->',
    '/* ... other methods ... */',
    '    # … previous lines omitted',
  ])('refuses %j', (marker) => {
    const p = file('m.py', original);
    expect(elidedRewrite(p, `import os\n\ndef main():\n    print("c")\n${marker}\n`)).toBe(marker.trim());
  });

  it('allows a real rewrite, a new file, and a placeholder the file already had', () => {
    const p = file('m.py', original);
    expect(elidedRewrite(p, original.replace('"b"', '"c"'))).toBeNull();
    expect(elidedRewrite(path.join(dir, 'new.py'), '# ... rest of the code unchanged\n')).toBeNull();
    const withMarker = file('t.md', 'Intro\n...\nmore text\n');
    expect(elidedRewrite(withMarker, 'Intro\n...\nmore text, edited\n')).toBeNull();
    // Ordinary prose and code with dots are not placeholders.
    expect(elidedRewrite(p, 'print("Loading...")\n# Wait for more data...\nx = range(10)  # 0...9\n')).toBeNull();
  });
});
