/**
 * Read-only questions to Windows in PowerShell's own language ("which monitors, microphones, USB devices, printers, drivers...").
 *
 * One general tool instead of one per device type. It runs without a card, so the check is a list of what may stand where, not a
 * list of what is bad: a pipeline of Get-* queries and shaping cmdlets, and inside { } and @{ } only expressions over the
 * properties of the current item. A word in the place of a command is refused unless it is one of those cmdlets (until
 * 2026-12-22 only names with a dash were looked at, so an alias or a program inside Where-Object { } would have run).
 * File contents, credentials and the clipboard are not readable through it. A refusal says how to write the query.
 */

const MAX_COMMAND_CHARS = 600;
/** Get-* cmdlets that return content or secrets rather than facts about the machine. */
const BLOCKED_GETTERS = /^get-(?:content|credential|storedcredential|secret\w*|clipboard|authenticodesignature|filehash|acl|itempropertyvalue|childitem|item)$/i; // browsing files (Get-ChildItem, Get-Item) stays with the file tools and their folder consent
const SHAPING_CMDLETS = new Set(['select-object', 'where-object', 'sort-object', 'format-list', 'format-table', 'convertto-json', 'measure-object', 'group-object', 'out-string']);
const MATH = /^\[(?:system\.)?math\]::(?:round|floor|ceiling|truncate|abs|max|min)$/i;
const CAST = /^\[(?:int|int64|long|double|decimal|string|datetime|bool|pscustomobject)\]$/i;
const COLUMN = "@{N='SizeGB';E={[math]::Round($_.Size/1GB,1)}}";
const SINGLE = `only a single pipeline of Get-* queries is allowed (no ; between commands, &, <, >, backticks, $( ) or method calls; only (Get-Date).AddDays(-14) is fine). A calculated column is fine: Select-Object Name, ${COLUMN}`;

const TOKEN = /(?<string>'(?:[^']|'')*'|"[^"]*")|(?<type>\[[\w.]+\](?:::\w+)?)|(?<variable>\$[\w:]+(?:\.\w+)*)|(?<open>@\{|@\(|\{|\()|(?<close>[)}])|(?<cmdlet>[A-Za-z]+-[A-Za-z][\w-]*)|(?<number>\d+(?:\.\d+)?(?:[kmgtp]b)?(?![\w.]))|(?<operator>-[A-Za-z]\w*:?)|(?<word>[A-Za-z0-9_*?%\\/.~][\w*?\\/.:~-]*)|(?<space>\s+)|(?<other>[\s\S])/g;

/**
 * A day counted from today, written in full with a plain number: it reads the clock and nothing else, so it is checked as the value it is. Only where
 * a value stands (after =, a comma, an open bracket or a comparison), so it can never be the brackets of some other call.
 */
const DAY_FROM_TODAY = /(?<=(?:[=,({]|\s-(?:gt|ge|lt|le|eq|ne))\s*)\(Get-Date\)\.(?:Date\.)?Add(?:Days|Hours|Minutes|Months)\(\s*-?\d{1,5}\s*\)(?=\s*(?:[)};,|]|$|-(?:and|or)\b))/gi;

export function readOnlyQueryProblem(command: string): string | null {
  const whole = command.trim();
  if (!whole) return 'the command is empty';
  if (whole.length > MAX_COMMAND_CHARS) return `the command is longer than ${MAX_COMMAND_CHARS} characters`;
  const text = whole.replace(DAY_FROM_TODAY, '0');
  if (/[&<>`]|\$\(|\.\w+\s*\(|\r|\n/.test(text)) return SINGLE;
  // PowerShell reads typographic quotes as quotes too, and fills in variables inside "...": both would hide what really runs.
  if (/[\u2018-\u201f]/.test(text)) return 'use plain quotes (\' or ")';
  if (/"[^"]*\$(?!_)[^"]*"/.test(text)) return 'a variable inside "..." is not allowed; use $_ and its properties';

  const frames: string[] = []; // what is open: "{", "@{", "(", "@("
  let command_ = true; // the next token stands where PowerShell expects a command or the start of an expression
  let key = false; // the next token is a name inside @{ }
  let first = true; let afterPipe = false;
  const tokens = [...text.matchAll(TOKEN)].map((m) => { const [kind, value] = Object.entries(m.groups!).find(([, v]) => v !== undefined)!; return { kind, value: value as string }; }).filter((t) => t.kind !== 'space');
  for (let i = 0; i < tokens.length; i += 1) {
    const { kind, value } = tokens[i]!; const next = tokens[i + 1]?.value; const top = frames[frames.length - 1];
    if (key) {
      if (value === '}') { frames.pop(); key = false; command_ = false; continue; }
      if ((kind !== 'word' && kind !== 'string') || next !== '=') return `inside @{ } write names and values, for example ${COLUMN}`;
      key = false; command_ = true; i += 1; continue;
    }
    if (value === ';') { if (top !== '@{' || command_) return SINGLE; key = true; continue; }
    if (value === '=' || (value === '+' && next === '+') || (value === '-' && next === '-')) return 'a query cannot set a value; compare with -eq';
    if (value === '|') { if (command_ || top === '@{') return 'an empty pipeline stage'; command_ = true; afterPipe = true; continue; }
    if (kind === 'cmdlet') {
      const lower = value.toLowerCase();
      if (BLOCKED_GETTERS.test(value)) return `${value} can return file contents or secrets and is not allowed; use list_directory or read_file for files, and system_folder_sizes for the size of folders`;
      if (!lower.startsWith('get-') && !SHAPING_CMDLETS.has(lower)) return `${value} is not allowed: only Get-* queries and Select/Where/Sort/Format/ConvertTo/Measure/Group-Object cmdlets are`;
      if (command_ && !afterPipe && !lower.startsWith('get-')) return 'the command must start with a Get-* cmdlet (for example Get-CimInstance Win32_VideoController)';
      if (command_ && afterPipe && !SHAPING_CMDLETS.has(lower)) return `a pipeline stage may only be Select/Where/Sort/Format/ConvertTo/Measure/Group-Object or Out-String, not "${value.slice(0, 40)}"`;
      command_ = false; first = false; afterPipe = false; continue;
    }
    if (first) return kind === 'type' ? SINGLE : 'the command must start with a Get-* cmdlet (for example Get-CimInstance Win32_VideoController)';
    if (afterPipe) return `a pipeline stage may only be Select/Where/Sort/Format/ConvertTo/Measure/Group-Object or Out-String, not "${value.slice(0, 40)}"`;
    if (kind === 'type') { if (!(MATH.test(value) && next === '(') && !CAST.test(value)) return `${value} is not allowed; [math]::Round( ) is`; continue; }
    if (kind === 'open') { frames.push(value); if (value === '@{') { key = true; command_ = false; } else command_ = true; continue; }
    if (kind === 'close') { const want = value === '}' ? ['{', '@{'] : ['(', '@(']; if (!want.includes(frames.pop() ?? '')) return `there is a "${value}" too many`; command_ = false; continue; }
    if (kind === 'variable' && !/^\$(?:_|psitem|true|false|null)(?:\.\w+)*$/i.test(value)) return `${value} is not known here; use $_ and its properties`;
    if (command_ && (kind === 'word' || (kind === 'other' && !/^[-!]$/.test(value)))) return `"${value.slice(0, 40)}" stands where a command is read; inside { } use $_ and its properties, for example { $_.Name -like '*x*' }`;
    // A comma or an operator is followed by a value, never by a command; "-not" and "!" keep the place open.
    if (command_ && (value === '-' || value === '!' || /^-not$/i.test(value))) continue;
    command_ = false;
  }
  if (frames.length) return 'a bracket is not closed';
  if (command_ || key) return 'an empty pipeline stage';
  return null;
}
