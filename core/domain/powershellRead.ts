/**
 * Whether a PowerShell one-liner only reads, and only inside one folder: "how many files, show me the first, count them by kind". Such a look asked
 * for approval in a folder set to Auto whenever Windows would not let Pandesh hold programs in it, and a job of an hour stood still at it with
 * nobody there (packaged app, 27 Dec 2026).
 *
 * It is a list of what is allowed, not of what is forbidden: known reading cmdlets, literals, properties, and a few text methods. Whatever is not
 * recognised (a call operator, a .NET type, a method, a write to a property, a path that leaves the folder or is put together) is not a read.
 */
import * as path from 'node:path';

const READS_A_PATH = new Set(['get-childitem', 'gci', 'ls', 'dir', 'get-content', 'gc', 'cat', 'type', 'get-item', 'gi', 'test-path', 'select-string', 'sls', 'import-csv', 'ipcsv', 'get-filehash', 'resolve-path', 'rvpa']);
const SAYS = new Set(['write-output', 'echo', 'write', 'write-host']);
const WORKS_ON_OBJECTS = new Set(['select-object', 'select', 'where-object', 'where', '?', 'sort-object', 'sort', 'group-object', 'group', 'measure-object', 'measure', 'convertfrom-csv', 'convertfrom-json', 'convertto-json', 'convertto-csv', 'format-table', 'ft', 'format-list', 'fl', 'out-string', 'split-path', 'join-path', 'compare-object', 'compare', 'diff', 'get-unique', 'get-date']);
const LOOPS = new Set(['foreach-object', 'foreach', '%']);
const WORDS = new Set(['if', 'else', 'elseif']);
/** Only of text: FileInfo has Delete, MoveTo, CopyTo and Replace, which are not in here. */
const METHODS = /^(?:trim|trimstart|trimend|tolower|toupper|split|startswith|endswith|contains|substring|indexof|padleft|padright|tostring)$/i;
const CONSTANTS = new Set(['_', 'psitem', 'true', 'false', 'null']);
/** Text that is put together can be a path nobody has seen; it may be printed and nothing else. */
const COMPOSES = /^(?:\+|-f|-join|-c?i?replace)$/i;

/** What these give comes out of a file: printed and counted, never taken as a path. */
const GIVES_CONTENT = /^(?:get-content|gc|cat|type|import-csv|ipcsv|convertfrom-csv|convertfrom-json|select-string|sls)$/i;

type Token = { kind: 'word' | 'text' | 'var' | 'op'; text: string; glued: boolean };

function tokens(src: string): Token[] | null {
  const out: Token[] = []; let i = 0;
  while (i < src.length) {
    const rest = src.slice(i); const space = /^\s+/.exec(rest);
    if (space) { if (/\n/.test(space[0])) out.push({ kind: 'op', text: ';', glued: false }); i += space[0].length; continue; }
    const glued = i > 0 && !/\s/.test(src[i - 1]!);
    const m = /^'(?:[^']|'')*'/.exec(rest) ?? /^\\"[^"\\]*(?:\\(?!")[^"\\]*)*\\"/.exec(rest);
    if (m) {
      let text = m[0].startsWith("'") ? m[0].slice(1, -1).replace(/''/g, "'") : m[0].slice(2, -2);
      if (!m[0].startsWith("'")) {
        // Between \" and \" cmd.exe itself reads along: nothing it would act on. A value inside may be a plain property only.
        if (/[&|<>^%`]/.test(text)) return null;
        text = text.replace(/\$\(\$(\w+)((?:\.\w+)*)\)/g, '$$$1$2'); if (/\$[({]/.test(text)) return null;
        for (const v of text.matchAll(/\$(\w+(?::\w+)?)/g)) out.push({ kind: 'var', text: `"${v[1]}`, glued: false });
      }
      out.push({ kind: 'text', text, glued }); i += m[0].length; continue;
    }
    const v = /^\$(?:\w+)(?![\w:])/.exec(rest); if (v) { out.push({ kind: 'var', text: v[0].slice(1), glued }); i += v[0].length; continue; }
    const op = /^(?:@\(|@\{|\+\+|\+=|[|;(){},=+!?%[\]])/.exec(rest);
    if (op) { out.push({ kind: 'op', text: op[0], glued }); i += op[0].length; continue; }
    const w = /^[\p{L}\p{N}_.\\/:*?~-]+/u.exec(rest); if (!w) return null; // & > < ` $( $env: # " and everything else
    out.push({ kind: 'word', text: w[0], glued }); i += w[0].length;
  }
  return out;
}

/** The command between powershell -Command "..." or null. */
function inner(command: string): string | null {
  const m = /^\s*(?:powershell|pwsh)(?:\.exe)?((?:\s+-(?:NoProfile|NonInteractive|NoLogo|ExecutionPolicy\s+\w+))*)\s+-(?:Command|c)\s+"([\s\S]*)"\s*(?:2>&1)?\s*$/i.exec(command);
  if (!m) return null;
  const src = m[2]!;
  // A quote that is not \" ends the text for cmd.exe, and what follows is a command of its own.
  return /(?<!\\)"/.test(src) || /%\w+%/.test(src) || /`/.test(src) || /--%/.test(src) ? null : src;
}

export function onlyReadsWithPowerShell(command: string, dir: string, secret: (file: string) => boolean = () => false): boolean {
  let src = inner(command); if (src === null || src.length > 4_000) return false;
  // [regex]::Escape(x) gives back text and does nothing else. As text that is put together it can be searched for, never opened.
  src = src.replace(/\[regex\]::Escape\(/gi, "(''+");
  const t = tokens(src); if (!t || !t.length) return false;
  const root = path.win32.resolve(dir).toLowerCase();
  const inside = (raw: string): boolean => {
    const p = raw.trim(); if (!p) return true;
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)|\.\.\.?$/.test(p) || /^~/.test(p) || /::/.test(p)) return false;
    if (secret(p)) return false;
    if (/^[\\/]/.test(p)) return false;
    if (/^[a-z]\w*:/i.test(p)) { if (!/^[a-z]:[\\/]/i.test(p)) return false; const full = path.win32.resolve(p).toLowerCase(); return full === root || full.startsWith(`${root}\\`); }
    return true;
  };
  const known = new Set<string>(CONSTANTS); const composed = new Set<string>();
  // One frame for each bracket: the cmdlet it stands in, and whether text was put together in this pipeline.
  type Frame = { close: string; cmd: string | null; at: boolean; composed: boolean; tainted: boolean; hash: boolean; statement: number };
  const top: Frame = { close: '', cmd: null, at: true, composed: false, tainted: false, hash: false, statement: 0 };
  const unseen = (y: Token) => COMPOSES.test(y.text) || (y.kind === 'text' && y.text.includes('$')) || (y.kind === 'word' && GIVES_CONTENT.test(y.text)) || (y.kind === 'var' && composed.has(y.text.replace(/^"/, '').toLowerCase())); const stack: Frame[] = [top];
  /** ('D:\\work\\code\\' + $names[3]): a folder that is inside, its slash, and one name that came from a listing or was written out: no way leads up. */
  const intoFolder = (i: number): boolean => {
    const a = t[i - 1]; const b = t[i + 1]; const name = b?.text.toLowerCase() ?? '';
    return a?.kind === 'text' && /[^\\/][\\/]$/.test(a.text) && t[i - 2]?.text === '(' && b?.kind === 'var' && known.has(name) && !composed.has(name) && !((name === '_' || name === 'psitem') && stack.some((s) => s.tainted));
  };
  for (let i = 0; i < t.length; i += 1) {
    const x = t[i]!; const f = stack[stack.length - 1]!; const next = t[i + 1];
    if (x.kind === 'op') {
      if (x.text === '|') { if (f.at) return false; f.cmd = null; f.at = true; continue; }
      if (x.text === ';' ) { f.cmd = null; f.at = true; f.composed = false; f.statement = i + 1; continue; }
      if (x.text === '(' || x.text === '@(' || x.text === '{' || x.text === '@{') {
        if (x.text === '(' && x.glued) { const m = t[i - 1]; if (m?.kind === 'word' && m.text.startsWith('.') && !METHODS.test(m.text.split('.').pop()!)) return false; if (m?.kind === 'var') return false; }
        if (x.text === '@{' && !/^(?:select-object|select|sort-object|sort|group-object|group|format-table|ft|format-list|fl)$/.test(f.cmd ?? '')) return false;
        stack.push({ close: x.text.endsWith('(') ? ')' : '}', cmd: x.text === '(' && f.cmd && (READS_A_PATH.has(f.cmd) || SAYS.has(f.cmd)) ? `(${f.cmd}` : null, at: true, composed: false, tainted: f.tainted || f.composed, hash: x.text === '@{', statement: i + 1 }); f.at = false; continue;
      }
      if (x.text === ')' || x.text === '}') { if (stack.length < 2 || f.close !== x.text) return false; stack.pop(); const up = stack[stack.length - 1]!; up.composed ||= f.composed; if (x.text === '}') up.at = up.cmd === null || WORDS.has(up.cmd); if (WORDS.has(up.cmd ?? '') && x.text === ')') { up.cmd = null; } continue; }
      if (x.text === '=' || x.text === '+=') {
        const a = t[i - 1]; const first = i - 1 === f.statement;
        if (f.hash) { if (!(a?.kind === 'word' && /^(?:n|name|l|label|e|expression)$/i.test(a.text))) return false; f.at = true; f.cmd = null; continue; }
        if (!first || a?.kind !== 'var' || CONSTANTS.has(a.text.toLowerCase()) || /^(?:ps|error|warning|verbose|debug|confirm|whatif|output|ofs|home|input|args|host|profile)/i.test(a.text)) return false;
        known.add(a.text.toLowerCase());
        // What the variable is made of, up to the end of the statement: put together, it may only be printed.
        // $p = 'D:\\work\\cards\\' + $x is the exception intoFolder makes: a folder that is inside, and one name that came from a listing or was written out.
        const [dirText, plus, one, end] = [t[i + 1], t[i + 2], t[i + 3], t[i + 4]]; const oneName = one?.text.toLowerCase() ?? '';
        if (x.text === '=' && dirText?.kind === 'text' && /[^\\/][\\/]$/.test(dirText.text) && !dirText.text.includes('$') && inside(dirText.text) && plus?.text === '+' && one?.kind === 'var' && !one.text.startsWith('"') && known.has(oneName) && !composed.has(oneName)
          && !CONSTANTS.has(oneName) && !stack.some((s) => s.tainted) && (!end || (end.kind === 'op' && /^[;}]$/.test(end.text)))) { composed.delete(a.text.toLowerCase()); f.at = true; continue; }
        let depth = 0; for (let k = i + 1; k < t.length; k += 1) { const y = t[k]!; if (y.kind === 'op' && /[({]$/.test(y.text)) depth += 1; if (y.kind === 'op' && /^[)}]$/.test(y.text)) { depth -= 1; if (depth < 0) break; } if (y.kind === 'op' && y.text === ';' && depth === 0) break; if (unseen(y)) composed.add(a.text.toLowerCase()); }
        f.at = true; continue;
      }
      // $i++ counts: a variable that has a value here, and nothing else in its statement.
      if (x.text === '++') { const a = t[i - 1]; if (!x.glued || i - 1 !== f.statement || a?.kind !== 'var' || !known.has(a.text.toLowerCase()) || CONSTANTS.has(a.text.toLowerCase()) || (next && !(next.kind === 'op' && /^[;)}]$/.test(next.text)))) return false; continue; }
      if (x.text === '+' && f.cmd?.startsWith('(') && intoFolder(i)) continue;
      if (x.text === '+') { if (!f.at) f.composed = true; if ([...stack].some((s) => READS_A_PATH.has((s.cmd ?? '').replace('(', '')))) return false; continue; }
      if (x.text === '[' && x.glued && t[i - 1]?.kind === 'var' && next?.kind === 'var' && !next.text.startsWith('"') && known.has(next.text.toLowerCase()) && t[i + 2]?.text === ']') { i += 2; continue; } // $files[$i]: one of them
      if (x.text === '[') { if (!x.glued || !(next?.kind === 'word' && /^-?\d+(?:\.\.-?\d+)?$/.test(next.text)) || t[i + 2]?.text !== ']') return false; i += 2; continue; }
      if (x.text === '?' || x.text === '%') { if (!f.at) return false; if (x.text === '%' && !(next?.kind === 'op' && next.text === '{')) return false; f.cmd = x.text; f.at = false; continue; }
      if (x.text === ',' || x.text === '!') continue;
      return false;
    }
    if (x.kind === 'var') {
      const name = x.text.replace(/^"/, '').toLowerCase();
      if (i === f.statement && next?.kind === 'op' && /^\+?=$/.test(next.text)) continue; // it gets its value here
      if (!known.has(name)) return false;
      const reads = READS_A_PATH.has((f.cmd ?? '').replace('(', ''));
      if (reads && (composed.has(name) || ((name === '_' || name === 'psitem') && stack.some((s) => s.tainted)))) return false;
      // $a$b is one text for PowerShell, and "." and ".\\x" make a way out of the folder.
      if (reads && x.glued && !x.text.startsWith('"') && t[i - 1]?.kind !== 'op') return false;
      if (composed.has(name)) f.composed = true;
      f.at = false; continue;
    }
    if (x.kind === 'text') {
      // What is searched for or compared with is no path: '^export', '\.ts$'.
      if (t[i - 1]?.kind === 'word' && /^-(?:Pattern|c?i?(?:not)?(?:match|like)|c?i?(?:eq|ne)|c?i?replace|Delimiter)$/i.test(t[i - 1]!.text) && !x.text.includes('$(')) { f.at = false; continue; }
      const dollar = x.text.includes('$'); if (dollar && READS_A_PATH.has((f.cmd ?? '').replace('(', '')) && !/^\$\w+(?:[\\/][^$]*)?$/.test(x.text)) return false; if (dollar) f.composed = true;
      if (x.glued && f.at === false && t[i - 1]?.kind === 'word') return false;
      // 'total: ' + $c.Count is put together to be printed, and nothing put together is ever taken as a path.
      const joined = (next?.kind === 'op' && next.text === '+') || (t[i - 1]?.kind === 'op' && t[i - 1]!.text === '+');
      if (joined && !stack.some((s) => READS_A_PATH.has((s.cmd ?? '').replace('(', '')))) { f.composed = true; f.at = false; continue; }
      if (!inside(x.text)) return false; f.at = false; continue; }
    // A word: a cmdlet where one can stand, else a parameter, a property, a number or a path.
    if (f.hash && next?.kind === 'op' && next.text === '=') continue;
    if (f.at && !/^-?\d+(?:\.\d+)?$/.test(x.text)) {
      const cmd = x.text.toLowerCase();
      if (WORDS.has(cmd)) { f.cmd = cmd; if (cmd === 'else') f.at = true; else f.at = false; continue; }
      // for ($i = 0; $i -lt $files.Count; $i++) { }: three statements in brackets, each looked at like any other.
      if (cmd === 'for') {
        if (!(next?.kind === 'op' && next.text === '(')) return false;
        stack.push({ close: ')', cmd: null, at: true, composed: false, tainted: f.tainted, hash: false, statement: i + 2 }); f.cmd = 'if'; f.at = false; i += 1; continue;
      }
      if (LOOPS.has(cmd)) {
        // foreach ($f in ...) { } names its variable; ForEach-Object takes a block, never the name of a method.
        if (cmd === 'foreach' && next?.kind === 'op' && next.text === '(' && t[i + 2]?.kind === 'var' && t[i + 3]?.text.toLowerCase() === 'in') {
          const v = t[i + 2]!.text.toLowerCase(); if (CONSTANTS.has(v)) return false; known.add(v); let depth = 1; for (let k = i + 4; k < t.length && depth; k += 1) { const y = t[k]!; if (y.kind === 'op' && /[({]$/.test(y.text)) depth += 1; if (y.kind === 'op' && /^[)}]$/.test(y.text)) depth -= 1; if (unseen(y)) composed.add(v); }
          stack.push({ close: ')', cmd: null, at: true, composed: false, tainted: f.tainted, hash: false, statement: i + 4 }); f.cmd = 'if'; f.at = false; i += 3; continue; }
        // ForEach-Object Name reads a property; any other word could be a method (Delete).
        if (next?.kind === 'word' && /^(?:Name|FullName|BaseName|Extension|Length|Line|LineNumber|Filename)$/i.test(next.text)) { f.cmd = cmd; f.at = false; i += 1; continue; }
        if (!(next?.kind === 'op' && next.text === '{')) return false;
        f.cmd = cmd; f.at = false; continue;
      }
      if (!READS_A_PATH.has(cmd) && !SAYS.has(cmd) && !WORKS_ON_OBJECTS.has(cmd)) return false;
      if (READS_A_PATH.has(cmd) && f.composed && cmd !== 'select-string' && cmd !== 'sls') return false; // text that comes down the pipe is searched by Select-String, not opened
      if (GIVES_CONTENT.test(cmd)) f.composed = true;
      f.cmd = cmd; f.at = false; continue;
    }
    f.at = false;
    if (COMPOSES.test(x.text)) { if (stack.some((s) => READS_A_PATH.has((s.cmd ?? '').replace('(', '')))) return false; f.composed = true; continue; }
    if (x.text.startsWith('-')) { if (/:./.test(x.text) || /^-(?:OutFile|FilePath|Destination|PipelineVariable|pv|OutVariable|ov|ErrorVariable|ev|WarningVariable|InformationVariable|Wait|Credential|Stream|AsJob|ComputerName)\b/i.test(x.text)) return false; continue; }
    if (x.glued && t[i - 1]?.kind === 'var') { if (!/^(?:\.\w+)+(?:-\d*)?$/.test(x.text) && (!/^[\\/]/.test(x.text) || /[\\/]\.\.(?:[\\/]|$)|:/.test(x.text))) return false; continue; } // $r\001.txt, $_.Name
    if (x.glued && x.text.startsWith('.') && t[i - 1]?.kind === 'op') continue; // (...).Count
    if (!inside(x.text)) return false;
  }
  return stack.length === 1;
}
