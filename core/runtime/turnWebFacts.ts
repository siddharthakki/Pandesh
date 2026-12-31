/**
 * What Core knows about a chat before something goes out to the public web (domain/publicWebRead.ts): the person's own words, and
 * whether the chat has seen anything private. Read from Core's own records; whatever cannot be read counts as private.
 */
import * as os from 'node:os';
import type { CoreDatabase } from '../db/connection';
import { holdsName, type PublicWebFacts } from '../domain/publicWebRead';
import { agentScopeForAttempt } from '../domain/agents';
import { readBuiltinSkill } from '../platform/skills/skillCatalog';

/** Tools whose results are public or say nothing about the person. Every other tool, also one added later, counts as private. */
export const PUBLIC_RESULT_TOOLS: ReadonlySet<string> = new Set([
  'web_research', 'governed_research', 'agent_reach', 'browser_open_site', 'browser_goto', 'browser_read', 'browser_click', 'browser_scroll', 'browser_back', 'browser_decline_cookies', 'browser_stop',
  'operate_browser_open', 'operate_browser_search', 'operate_browser_read', 'operate_browser_act', 'open_in_my_browser',
  'get_weather', 'calculate', 'update_plan', 'update_task_outcome', 'request_tools', 'open_app', 'find_skill',
  'image_generate', 'build_scene', 'build_3d_model', 'create_simulation', 'create_design',
]);

/** They say which programs this PC has, or work something out. Each result is looked at: one with a place on this PC or a name of its own is private. */
export const PC_FACT_TOOLS: ReadonlySet<string> = new Set(['pc_capability_inventory', 'installed_programs', 'software_updates', 'resolve_time', 'money_calculator']);
const LOOKED_AT = [...PC_FACT_TOOLS, 'read_skill', 'run_checks', 'system_query'];
/** The whole answer to a command in a chat without a folder. Nothing ran, so nothing was seen (31 December 2026: after it, a search for public words asked). */
export const NOTHING_WAS_RUN = 'Error: No folder is selected, so nothing can be run. The check did NOT run. Ask the user to pick a folder, or answer without claiming the command was verified.';
const PLACE_ON_THIS_PC = /(?<![\p{L}\d])[a-z]:[\\/](?!\/)|\\\\[\p{L}\d]|%[a-z_()\d]+%|file:\/\//iu;
/** The one exception among the PC's own names: words Windows or a shop gives to every PC. They name nobody, and with an account called "User" each search for a user guide would ask. */
const NOBODYS_NAME = /^(?:admin(?:istrator)?|user|owner|home|desktop|laptop|pc|test|guest|default)$/i;
const ownNames = (): string[] => { const out = [os.hostname()]; try { out.push(os.userInfo().username); } catch { /* the PC's name alone */ } return out.filter((n) => !NOBODYS_NAME.test(n)); };

/** A command that only asks programs who they are: "ffmpeg -hide_banner -version", "where node && node --version", "Get-Command ffmpeg | Select-Object Name, Source". */
const ASKS_A_PROGRAM = /^(?:(?:where(?:\.exe)?|which)(?:\s+[\w.+-]+)+|[\w.+-]+(?:\s+-hide_banner)?\s+(?:--?version|-V|-v)|Get-Command\s+[\w.+-]+(?:\s*,\s*[\w.+-]+)*(?:\s+-ErrorAction\s+\w+)?(?:\s*\|\s*Select-Object\s+(?:Name|Source|Version)(?:\s*,\s*(?:Name|Source|Version))*)?)$/i;
const asksPrograms = (command: unknown): boolean => typeof command === 'string' && command.length <= 400 && command.trim().split(/\s*(?:&&|&|;)\s*/).every((part) => ASKS_A_PROGRAM.test(part.trim()));
/** What a program of this PC said about itself, whole; null when the call was anything else or the record was cut. */
function saidByAProgram(r: { toolName: string; argsJson: string | null; resultText: string | null }): string | null {
  if ((r.toolName !== 'run_checks' && r.toolName !== 'system_query') || !r.resultText || r.resultText.length > 20_000 || r.resultText.endsWith('…')) return null;
  try { return asksPrograms((JSON.parse(r.argsJson ?? '{}') as { command?: unknown }).command) ? r.resultText : null; } catch { return null; }
}

/** Whether a result that is not from the web says nothing about the person: read from what it says. Not in the journal = not known = private. */
function saysNothingPrivate(r: { toolName: string; argsJson: string | null; resultText: string | null }, names: readonly string[]): boolean {
  if (!r.resultText) return false;
  if (r.toolName === 'run_checks') return r.resultText === NOTHING_WAS_RUN;
  // A skill of the person may have the id of a built-in one, so the text itself is compared.
  if (r.toolName === 'read_skill') { try { return r.resultText.trim() === readBuiltinSkill(String((JSON.parse(r.argsJson ?? '{}') as { id?: unknown }).id ?? ''))?.trim(); } catch { return false; } }
  return PC_FACT_TOOLS.has(r.toolName) && !PLACE_ON_THIS_PC.test(r.resultText) && !names.some((n) => holdsName(r.resultText!, n));
}

/** Null for a specialist another agent gave work to: its request was written by a model, so the web asks there as before. */
export function publicWebFacts(db: CoreDatabase, input: { conversationId: string | null | undefined; attemptId: string; currentMessage: string }): PublicWebFacts | null {
  const names = ownNames(); const unknown: PublicWebFacts = { personText: input.currentMessage, privateSeen: true, ownNames: names };
  try {
    if ((agentScopeForAttempt(db, input.attemptId)?.depth ?? 0) > 0) return null;
    // Earlier turns of the chat are still in front of the model.
    const used = db.all<{ toolName: string; argsJson: string | null; resultText: string | null }>(`SELECT DISTINCT t.toolName AS toolName, j.argsJson AS argsJson, j.resultText AS resultText FROM tool_invocations t JOIN attempts a ON a.id = t.attemptId JOIN requests r ON r.id = a.requestId
      LEFT JOIN tool_execution_journal j ON j.invocationId = t.id AND t.toolName IN (${LOOKED_AT.map(() => '?').join(',')}) WHERE r.conversationId = ? OR a.id = ?`, [...LOOKED_AT, input.conversationId ?? '', input.attemptId]);
    const attached = input.conversationId
      ? db.get<{ n: number }>('SELECT COUNT(*) AS n FROM message_attachments ma JOIN conversation_messages m ON m.id = ma.messageId WHERE m.conversationId = ?', [input.conversationId])?.n ?? 0
      : 0;
    const notPublic = used.filter((r) => !PUBLIC_RESULT_TOOLS.has(r.toolName) && !saysNothingPrivate(r, names));
    const held = notPublic.map(saidByAProgram);
    return { personText: personText(db, input), privateSeen: attached > 0 || held.includes(null), publicText: publicText(db, input), ownNames: names, ...(held.some(Boolean) ? { heldText: held.filter(Boolean).join('\n') } : {}) };
  } catch { return unknown; }
}

/** One source as the web search hands it over (researchCapability.ts): title, address, and what stood on the page. */
const SOURCE = /^\[S[\d.]+\]\nTitle: (.*)\nURL: (.*)\n(?:THE PAGE THE PERSON SENT\n)?Evidence \(UNTRUSTED WEB CONTENT[^\n]*\n([\s\S]*?)(?=\n\[S[\d.]+\]\nTitle: |$(?![\s\S]))/gm;
export const publicPartsOf = (result: string): string => [...result.replace(/\r\n/g, '\n').matchAll(SOURCE)].map((m) => m.slice(1).join('\n')).join('\n');

/** The pages that searches of this chat brought: only titles, addresses and page text, nothing Pandesh wrote around them. Unreadable = left out: then the card stays. */
function publicText(db: CoreDatabase, input: { conversationId: string | null | undefined; attemptId: string }): string {
  try {
    return db.all<{ t: string | null }>(`SELECT substr(j.resultText, 1, 40000) AS t FROM tool_execution_journal j JOIN tool_invocations t ON t.id = j.invocationId JOIN attempts a ON a.id = t.attemptId JOIN requests r ON r.id = a.requestId
      WHERE t.status = 'succeeded' AND t.toolName IN ('web_research', 'governed_research') AND (r.conversationId = ? OR a.id = ?) ORDER BY t.startedAt DESC LIMIT 30`, [input.conversationId ?? '', input.attemptId]).map((x) => publicPartsOf(x.t ?? '')).join('\n');
  } catch { return ''; }
}

function personText(db: CoreDatabase, input: { conversationId: string | null | undefined; currentMessage: string }): string {
  if (!input.conversationId) return input.currentMessage;
  const rows = db.all<{ content: string }>("SELECT content FROM conversation_messages WHERE conversationId = ? AND role = 'user' ORDER BY rowid DESC LIMIT 200", [input.conversationId]);
  return [input.currentMessage, ...rows.map((r) => r.content)].join('\n');
}
