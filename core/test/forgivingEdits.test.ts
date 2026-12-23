/** A partial edit forgives the way the text was quoted, never which words it has. Checked on real files, byte for byte. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { anchoredWriteContent } from '../runtime/anchoredWrite';
import { quotedTextNote, type AnchorMatchKind } from '../runtime/forgivingAnchor';
import { reconcileFileWrite } from '../runtime/replayGuard';
import { buildTextEditProposal, resolveAnchoredEdit } from '../runtime/textEditProposal';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forgiving-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const file = (name: string, text: string) => { const p = path.join(dir, name); fs.writeFileSync(p, text, 'utf8'); return p; };

/** [name, file text, find, replace, expected file text, kind of match] */
const EDITS: Array<[string, string, string, string, string, AnchorMatchKind]> = [
  ['exact, CRLF', 'a\r\nb\r\nc\r\n', 'b\n', 'B\n', 'a\r\nB\r\nc\r\n', 'exact'],
  ['exact, part of a line', 'let n = 1;\n', 'n = 1', 'n = 2', 'let n = 2;\n', 'exact'],
  ['trailing spaces in the file', 'one  \ntwo\t\nthree   \n', 'one\ntwo', 'ONE\nTWO', 'ONE\nTWO\t\nthree   \n', 'line_ends'],
  ['trailing spaces in the file, CRLF', 'x \r\none  \r\ntwo\r\nz \r\n', 'one\ntwo\n', '1\n2\n', 'x \r\n1\r\n2\r\nz \r\n', 'line_ends'],
  ['trailing spaces only in the quote', 'a = 1\nb = 2\n', 'a = 1   \nb = 2', 'a = 3\nb = 4', 'a = 3\nb = 4\n', 'line_ends'],
  ['trailing space on the last quoted line', 'a = 1\nb = 2\n', 'b = 2 ', 'b = 5', 'a = 1\nb = 5\n', 'line_ends'],
  ['starts in the middle of a line', 'x = foo(a,  \n        b)  # c\n', 'foo(a,\n        b)', 'bar(a,\n        b)', 'x = bar(a,\n        b)  # c\n', 'line_ends'],
  ['mixed line ends, the rest untouched', 'a\nb\nc\r\nd\n', 'a\nb', 'A\nB', 'A\nB\nc\r\nd\n', 'line_ends'],
  ['no final newline', 'a  \nb', 'a\nb', 'c\nd', 'c\nd', 'line_ends'],
  ['BOM survives', '\uFEFFa  \nb\n', 'a\nb', 'c\nb', '\uFEFFc\nb\n', 'line_ends'],
  ['Python, quoted without indentation', 'class A:\n    def f(self):\n        return 1\n', 'def f(self):\n    return 1', 'def f(self):\n    x = 2\n    return x', 'class A:\n    def f(self):\n        x = 2\n        return x\n', 'indentation'],
  ['Python, quoted too deep', 'def f():\n    a()\n    b()\n', '        a()\n        b()', '        a()\n        c()', 'def f():\n    a()\n    c()\n', 'indentation'],
  ['Python, CRLF and too shallow', 'if x:\r\n    if y:\r\n        go()\r\nend()\r\n', 'if y:\n    go()\n', 'if y:\n    stop()\n', 'if x:\r\n    if y:\r\n        stop()\r\nend()\r\n', 'indentation'],
  ['spaces quoted for a tab file', 'func f() {\n\tif a {\n\t\tb()\n\t}\n}\n', '    if a {\n        b()\n    }', '    if a {\n        c()\n        if d {\n            e()\n        }\n    }', 'func f() {\n\tif a {\n\t\tc()\n\t\tif d {\n\t\t\te()\n\t\t}\n\t}\n}\n', 'indentation'],
  ['tabs quoted for a space file', 'a:\n  b:\n    c: 1\n', '\tb:\n\t\tc: 1', '\tb:\n\t\tc: 2', 'a:\n  b:\n    c: 2\n', 'indentation'],
  ['unindented quote of a tab file, new deeper line', '{\n\tfoo();\n\tbar();\n}\n', 'foo();\nbar();', 'if (x) {\n    foo();\n}\nbar();', '{\n\tif (x) {\n\t\tfoo();\n\t}\n\tbar();\n}\n', 'indentation'],
  ['blank line inside the block', 'def f():\n    a()\n\n    b()\n', 'a()\n\nb()', 'a()\n\nc()', 'def f():\n    a()\n\n    c()\n', 'indentation'],
  ['delete a block by its unindented quote', 'x:\n    a()\n    b()\ny()\n', 'a()\nb()\n', '', 'x:\ny()\n', 'indentation'],
  ['indentation and trailing spaces together', '    a()  \n    b()\n', 'a()\nb()', 'c()\nd()', '    c()\n    d()\n', 'indentation'],
  ['written \\n', 'a()\nb()\nc()\n', 'a()\\nb()', 'a()\\nd()', 'a()\nd()\nc()\n', 'escapes'],
  ['written \\n, CRLF', 'a()\r\nb()\r\n', 'a()\\nb()', 'x()\\ny()', 'x()\r\ny()\r\n', 'escapes'],
  ['written \\t', 'k:\n\tv = 1\n', 'k:\\n\\tv = 1', 'k:\\n\\tv = 2', 'k:\n\tv = 2\n', 'escapes'],
  ['quoted from the first word of its first line, the lines below too shallow', '  <ul>\n        <li>Sa</li>\n        <li>So</li>\n      </ul>\n', '<li>Sa</li>\n    <li>So</li>\n  </ul>', '<li>Sa</li>\n    <li>24.</li>\n    <li>So</li>\n  </ul>', '  <ul>\n        <li>Sa</li>\n        <li>24.</li>\n        <li>So</li>\n      </ul>\n', 'indentation'],
  ['quoted from the first word, the lines below one space too deep', 'if (hit) {\n      let points = 1;\n      show();\n      return;\n}\n', 'let points = 1;\n       show();\n       return;', 'show();\n       return;', 'if (hit) {\n      show();\n      return;\n}\n', 'indentation'],
  ['quoted from the first word, replaced by one line', 'x:\n    a()\n    b()\n', 'a()\n  b()', 'c()', 'x:\n    c()\n', 'indentation'],
  ['a stray sign in a closing tag, and it does not get into the file', '<footer>Tel. 12</footer>\n', '<footer>Tel. 12</footer\\>', '<footer>Tel. 34</footer\\>', '<footer>Tel. 34</footer>\n', 'escapes'],
  ['a stray sign in both tags', '<footer>Tel. 12</footer>\n', '<footer\\>Tel. 12</footer\\>', '<footer\\>Tel. 34</footer>', '<footer>Tel. 34</footer>\n', 'escapes'],
  ['the last sign of the last tag came out wrong', '<footer>Tel. 12</footer>\n', '<footer>Tel. 12</footer|', '<footer>Tel. 34</footer|', '<footer>Tel. 34</footer>\n', 'escapes'],
  ['a stray sign in a closing tag and another indentation', '      <li>So</li>\n    </ul>\n', '  <li>So</li>\n</ul\\>', '  <li>Mo</li>\n</ul\\>', '      <li>Mo</li>\n    </ul>\n', 'escapes'],
  ['a space in a closing tag, and it does not get into the file', '<main>\n  <footer>Tel. 12</footer>\n</main>\n', '<footer>Tel. 12</footer >', '<footer>Tel. 34</footer >', '<main>\n  <footer>Tel. 34</footer>\n</main>\n', 'tag_spaces'],
  ['spaces between and around attributes, CRLF', '<a  class="x"\r\n   href="a.html" >Go</a>\r\n', '<a class = "x" href="a.html">Go</a>', '<a class="x" href="b.html">Go</a>', '<a class="x" href="b.html">Go</a>\r\n', 'tag_spaces'],
  ['a line added after a quoted string', 'msg = "hi"\n', 'msg = \\"hi\\"', 'msg = \\"hi\\"\\nprint(msg)', 'msg = "hi"\nprint(msg)\n', 'escapes'],
  ['a quoted string added between lines', 'a\nb\n', 'a\\nb', 'a\\nprint(\\"x\\")\\nb', 'a\nprint("x")\nb\n', 'escapes'],
  ['a one-letter condition is no drive', 'a\nb\n', 'a\\nb', 'if X:\\n\\ta\\nb', 'if X:\n\ta\nb\n', 'escapes'],
  ['an apostrophe is no string', 'a\nb\n', 'a\\nb', "# don't\\na\\nb", "# don't\na\nb\n", 'escapes'],
  ['written \\"', 'print("hi")\n', 'print(\\"hi\\")', 'print(\\"bye\\")', 'print("bye")\n', 'escapes'],
  ['a \\n that is in the file stays exact', 'print("a\\n")\n', 'print("a\\n")', 'print("b\\n")', 'print("b\\n")\n', 'exact'],
];

/** [name, file text, find, replace, refusal code] */
const REFUSED: Array<[string, string, string, string, 'anchor_not_found' | 'anchor_ambiguous']> = [
  ['two places once spaces in tags are ignored', '<p>a</p>\n<p >a</p >\n', '<p>a</p\t>', '<p>b</p>', 'anchor_ambiguous'],
  ['a space in a quoted value counts', '<p class="a b">x</p>\n', '<p class="ab" >x</p>', 'y', 'anchor_not_found'],
  ['a space in the text counts', '<p>ab</p>\n', '<p>a b</p >', 'y', 'anchor_not_found'],
  ['two exact places', 'x\nx\n', 'x', 'y', 'anchor_ambiguous'],
  ['two places once trailing spaces are ignored', 'a \nb\n--\na\t\nb\n', 'a\nb', 'c', 'anchor_ambiguous'],
  ['two places once indentation is ignored', 'if p:\n    go()\n    end()\nif q:\n        go()\n        end()\n', 'go()\nend()', 'x()', 'anchor_ambiguous'],
  ['two places after unescaping', 'a\nb\na\nb\n', 'a\\nb', 'c', 'anchor_ambiguous'],
  ['uneven indentation (Python)', 'if x:\n    a()\n    b()\n', 'a()\n    b()  # no', 'c()', 'anchor_not_found'],
  ['uneven indentation: nesting differs', 'if x:\n    a()\n    b()\n', '  a()\n      b()', 'c()', 'anchor_not_found'],
  ['uneven indentation (YAML)', 'a:\n  b: 1\n  c: 2\n', 'b: 1\n  c: 2 \nd', 'x', 'anchor_not_found'],
  ['uneven tabs for spaces', '\ta()\n\t\tb()\n\t\t\tc()\n', '    a()\n        b()\n          c()', 'x', 'anchor_not_found'],
  ['similar words only', 'const total = price + tax;\n', 'const total = price * tax;', 'x', 'anchor_not_found'],
  ['other spacing inside a line', 'a  =  1\n', 'a = 1', 'a = 2', 'anchor_not_found'],
  ['not inside a word', 'max = 1\n', 'x = 1  ', 'x = 2', 'anchor_not_found'],
  ['stray spaces in the quote mean the line ends there', 'return value\n', 'return  ', 'yield', 'anchor_not_found'],
  ['a written \\n inside a string of the new text', 'print("hi")\n', 'print(\\"hi\\")', 'print(\\"a\\nb\\")', 'anchor_not_found'],
  ["a pattern string with a prefix", "msg = \"hi\"\n", "msg = \\\"hi\\\"", "msg = \\\"hi\\\"\\nparts = re.split(r'\\n', s)", 'anchor_not_found'],
  ["a format string", "msg = \"hi\"\n", "msg = \\\"hi\\\"", "msg = f'{a}\\n'", 'anchor_not_found'],
  ["a pattern between slashes", "msg = \"hi\"\n", "msg = \\\"hi\\\"", "msg = \\\"hi\\\"\\nparts = s.split(/\\r?\\n/)", 'anchor_not_found'],
  ["a Windows path", "msg = \"hi\"\n", "msg = \\\"hi\\\"", "msg = \\\"hi\\\"\\ncd C:\\new\\table", 'anchor_not_found'],
  ['written escapes next to real line breaks', 'a\nb\n', 'a\\nb', 'print("\\n")\nb', 'anchor_not_found'],
  ['a new line that cannot be moved the same way', '    a()\n    b()\n', '\t\ta()\n\t\tb()', 'c()', 'anchor_not_found'],
  ['quoted from the first word, a new line that is not under the quoted ones', '    a()\n    b()\n', 'a()\n  b()', 'a()\nc()', 'anchor_not_found'],
  ['quoted from the first word, the lines below uneven', '    a()\n    b()\n    c()\n', 'a()\n  b()\n   c()', 'x', 'anchor_not_found'],
  ['only blanks', 'a\nb\n', '   \n  ', 'x', 'anchor_not_found'],
];

describe('forgiving partial edits', () => {
  it.each(EDITS)('%s', (_name, before, find, replace, after, matched) => {
    const p = file('f.txt', before);
    const r = anchoredWriteContent(p, find, replace, 'f.txt');
    expect(r).toEqual({ ok: true, content: after, matched });
  });

  it.each(REFUSED)('refused: %s', (_name, before, find, replace, code) => {
    const p = file('f.txt', before);
    expect(anchoredWriteContent(p, find, replace, 'f.txt')).toMatchObject({ ok: false, reason: code });
    expect(fs.readFileSync(p, 'utf8')).toBe(before);
  });

  it('keeps today\'s ambiguous message and counts the places', () => {
    expect(resolveAnchoredEdit('a \nb\na \nb\n', 'a\nb', 'c')).toEqual({ ok: false, code: 'anchor_ambiguous', reason: 'find text occurs 2 times; it must occur exactly once' });
  });

  it('the proposal diff and hash are of the real resulting content', () => {
    const p = file('m.py', 'def f():\r\n    return 1\r\n');
    const built = buildTextEditProposal({ workspaceRoot: dir, requestedPath: 'm.py', find: 'def f():\nreturn 1', replace: 'x' });
    expect(built).toMatchObject({ error: 'find text was not found in the file' }); // one line indented, one not: uneven
    const ok = buildTextEditProposal({ workspaceRoot: dir, requestedPath: 'm.py', find: '\treturn 1', replace: '\treturn 2' });
    if (!ok || 'error' in ok) throw new Error('refused');
    expect(ok.matched).toBe('indentation');
    expect(ok.content).toBe('def f():\r\n    return 2\r\n');
    expect(ok.presentation.diff).toContain('+    return 2');
    expect(fs.readFileSync(p, 'utf8')).toBe('def f():\r\n    return 1\r\n'); // a proposal writes nothing
  });

  it.each([
    ['a list', '<ul>\n  <li>So</li>\n</ul>\n', '<li>So</li>', '<li>So</li>\n  <li>24.</li>\n</ul>', '<ul>\n  <li>So</li>\n  <li>24.</li>\n</ul>\n', '</ul>'],
    ['a function, CRLF', 'f() {\r\n  a();\r\n}\r\n', '  a();\n', '  a();\n  b();\n}\n', 'f() {\r\n  a();\r\n  b();\r\n}\r\n', '}'],
  ])('does not write the closing line behind the place twice: %s', (_name, before, find, replace, after, leftOut) => {
    expect(anchoredWriteContent(file('f.txt', before), find, replace, 'f.txt')).toMatchObject({ ok: true, content: after, leftOut });
  });
  it('writes a closing line that belongs to the new text', () => {
    const nested = anchoredWriteContent(file('a.txt', 'if (x) {\n  a();\n}\n'), '  a();', '  if (y) {\n  a();\n}', 'a.txt');
    expect(nested).toEqual({ ok: true, content: 'if (x) {\n  if (y) {\n  a();\n}\n}\n', matched: 'exact' });
    // The file lacks it: the edit repairs that.
    expect(anchoredWriteContent(file('b.txt', '{\n  a();\nend\n'), '  a();', '  a();\n}', 'b.txt')).toEqual({ ok: true, content: '{\n  a();\n}\nend\n', matched: 'exact' });
  });

  it('a word everywhere is not changed inside longer words, and those are named', () => {
    const p = file('menu.txt', 'rice soup\nfried rice, no price given\n');
    expect(anchoredWriteContent(p, 'rice', 'potato', 'menu.txt', true)).toEqual({ ok: true, content: 'potato soup\nfried potato, no price given\n', matched: 'exact', places: 2, spared: ['price'] });
    expect(anchoredWriteContent(p, 'rice,', 'potato,', 'menu.txt', true)).toMatchObject({ content: 'rice soup\nfried potato, no price given\n', places: 1 });
    expect(anchoredWriteContent(file('b.txt', 'price\nprices\n'), 'price', 'cost', 'b.txt', true)).toMatchObject({ content: 'cost\nprices\n', spared: ['prices'] });
    expect(anchoredWriteContent(file('c.txt', 'width widths'), 'idth', 'ide', 'c.txt', true)).toMatchObject({ content: 'wide wides', places: 2 });
  });

  it('says in a few words that the quoted text differed', () => {
    expect(quotedTextNote('exact')).toBe('');
    for (const kind of ['line_ends', 'indentation', 'escapes', 'tag_spaces'] as const) expect(quotedTextNote(kind)).toMatch(/quoted text/i);
  });

  it('a cut-off deletion that was only quoted differently is not taken as done', () => {
    file('d.txt', '    a()\n    b()\n');
    const args = { filePath: 'd.txt', find: 'a()\nb()\n', replace: '' };
    expect(reconcileFileWrite(args, dir)).toBe('differs');
    file('d.txt', '');
    expect(reconcileFileWrite(args, dir)).toBe('in_place');
  });
});
