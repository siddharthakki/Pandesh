/**
 * Read-only questions to Windows in PowerShell's own language ("which monitors, microphones, USB devices, printers, drivers...").
 *
 * One general tool instead of one per device type. Only a pipeline of Get-* queries and shaping cmdlets is accepted, with no
 * statement separators, redirection, method calls, type accessors or sub-expressions, so nothing can change the machine or run
 * code. File contents, credentials and the clipboard are not readable through it. A command that does not pass is refused with
 * the reason, and the model corrects it.
 */

const MAX_COMMAND_CHARS = 600;
/** Get-* cmdlets that return content or secrets rather than facts about the machine. */
const BLOCKED_GETTERS = /^get-(?:content|credential|storedcredential|secret\w*|clipboard|authenticodesignature|filehash|acl|itempropertyvalue|childitem|item)$/i; // browsing files (Get-ChildItem, Get-Item) stays with the file tools and their folder consent
const SHAPING_CMDLETS = new Set(['select-object', 'where-object', 'sort-object', 'format-list', 'format-table', 'convertto-json', 'measure-object', 'group-object', 'out-string']);

export function readOnlyQueryProblem(command: string): string | null {
  const text = command.trim();
  if (!text) return 'the command is empty';
  if (text.length > MAX_COMMAND_CHARS) return `the command is longer than ${MAX_COMMAND_CHARS} characters`;
  if (/[;&<>`]|\$\(|::|\.\w+\s*\(|\r|\n/.test(text)) return 'only a single pipeline of Get-* queries is allowed (no ;, &, <, >, backticks, $( ), :: or method calls)';
  const stages = text.split('|').map((s) => s.trim());
  if (stages.some((s) => !s)) return 'an empty pipeline stage';
  // Quoted text is data (names, filters), not commands.
  const bare = text.replace(/'[^']*'|"[^"]*"/g, ' ');
  for (const token of bare.match(/(?<![\w$.-])[A-Za-z]+-[A-Za-z][\w-]*/g) ?? []) {
    const lower = token.toLowerCase();
    if (lower.startsWith('get-')) { if (BLOCKED_GETTERS.test(token)) return `${token} can return file contents or secrets and is not allowed`; continue; }
    if (!SHAPING_CMDLETS.has(lower)) return `${token} is not allowed: only Get-* queries and Select/Where/Sort/Format/ConvertTo/Measure/Group-Object cmdlets are`;
  }
  const first = stages[0]!;
  if (!/^get-[a-z]/i.test(first)) return 'the command must start with a Get-* cmdlet (for example Get-CimInstance Win32_VideoController)';
  for (const stage of stages.slice(1)) {
    const name = (stage.match(/^[A-Za-z]+-[A-Za-z][\w-]*/) ?? [''])[0]!.toLowerCase();
    if (!SHAPING_CMDLETS.has(name)) return `a pipeline stage may only be Select/Where/Sort/Format/ConvertTo/Measure/Group-Object or Out-String, not "${stage.slice(0, 40)}"`;
  }
  return null;
}
