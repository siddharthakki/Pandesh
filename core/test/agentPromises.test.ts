/**
 * A specialist's role is what the lead reads when it plans, and its instructions are what the specialist believes it can do. Each thing they
 * promise needs a tool that does it (2026-12-22: "sort these files" went to Operations, which promised it and could move nothing).
 */
import { expect, it } from 'vitest';
import { BUILTIN_AGENTS, type AgentDefinition } from '../domain/agents';

const PROMISES: Array<[words: RegExp, needs: RegExp]> = [
  [/\bread\b/i, /^read_file$/], [/\bfind\b/i, /^find_|^search_|^web_research$/], [/\bwrite\b/i, /^write_file$|^propose_skill$/], [/\bmove\b/i, /^move_file$/], [/\brename\b/i, /^move_file$/], [/\bcopy\b/i, /^copy_file$/],
  [/\bdelete\b/i, /^delete_|_delete/], [/\bprint(?:ers?)?\b/i, /^print_|^list_printers$/], [/\bdrives\b/i, /^list_system_drives$/], [/\bsystem health\b/i, /^system_hardware_telemetry$/], [/\bapps\b/i, /^open_app$|^operate_/],
  [/\bOffice\b/, /^create_office_document$/], [/\bPDF files\b/, /^pdf_merge$/], [/\breminders?\b/i, /^create_reminder$/], [/\bcommitments?\b/i, /^create_commitment$/], [/\broutines?\b/i, /^routine_/], [/\bcalendar\b/i, /^calendar_create_event$/],
  [/\bbriefings?\b/i, /^get_briefing_data$/], [/\btests\b/i, /^run_checks$/], [/\bpreviews?\b/i, /^inspect_page$|^browser_/], [/\bcoding engines\b/i, /^delegate_to_/], [/\bpublic research\b/i, /^web_research$/], [/\bnarrated video\b/i, /^media_produce_video$/],
];
/** What a sentence rules out is no promise: "never installs", "no outreach is sent", "stay with the user". */
const promised = (text: string) => text.split(/(?<=[.;:])\s+|\(/).filter((s) => !/\b(?:never|no|not|without|nothing)\b/i.test(s)).join(' ');
const has = (a: AgentDefinition, needs: RegExp) => a.tools.some((t) => needs.test(t) || (t.endsWith('*') && needs.test(t.slice(0, -1)))) ;

it('each specialist holds a tool for what its role promises', () => {
  const missing: string[] = [];
  for (const a of BUILTIN_AGENTS.filter((x) => x.kind === 'builtin' && x.tools.length && x.id !== 'chief')) {
    // Brackets in a role say what is included ("Files (move, copy)") or ruled out ("(no outreach is sent)"): both are read.
    for (const [words, needs] of PROMISES) if (words.test(promised(a.role)) && !has(a, needs)) missing.push(`${a.id}: "${words.source}" needs ${needs.source}`);
  }
  expect(missing).toEqual([]);
});

it('Operations and Personal, which change things for the person, also hold what their rules tell them to do', () => {
  const missing: string[] = [];
  for (const id of ['operations', 'personal']) {
    const a = BUILTIN_AGENTS.find((x) => x.id === id)!;
    for (const [words, needs] of PROMISES) if (words.test(promised(`${a.instructions} ${a.workingRules ?? ''}`)) && !has(a, needs)) missing.push(`${id}: "${words.source}" needs ${needs.source}`);
  }
  expect(missing).toEqual([]);
});

it('the comparison finds a promise without a tool', () => {
  const ops = BUILTIN_AGENTS.find((x) => x.id === 'operations')!;
  const without = { ...ops, tools: ops.tools.filter((t) => t !== 'move_file') };
  expect(/\bmove\b/i.test(promised(ops.role)) && !has(without, /^move_file$/)).toBe(true);
});

it('an Office or PDF file has an owner, and making a calendar entry still asks', () => {
  for (const id of ['operations', 'coding']) for (const t of ['create_office_document', 'office_app_edit', 'pdf_merge', 'pdf_extract_pages']) expect(BUILTIN_AGENTS.find((a) => a.id === id)!.tools).toContain(t);
  expect(BUILTIN_AGENTS.find((a) => a.id === 'personal')!.alwaysAsk).toContain('calendar_write');
});
