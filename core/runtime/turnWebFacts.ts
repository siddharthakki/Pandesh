/**
 * What Core knows about a chat before something goes out to the public web (domain/publicWebRead.ts): the person's own words, and
 * whether the chat has seen anything private. Read from Core's own records; whatever cannot be read counts as private.
 */
import * as os from 'node:os';
import type { CoreDatabase } from '../db/connection';
import type { PublicWebFacts } from '../domain/publicWebRead';
import { agentScopeForAttempt } from '../domain/agents';

/** Tools whose results are public or say nothing about the person. Every other tool, also one added later, counts as private. */
export const PUBLIC_RESULT_TOOLS: ReadonlySet<string> = new Set([
  'web_research', 'governed_research', 'agent_reach', 'browser_open_site', 'browser_goto', 'browser_read', 'browser_click', 'browser_scroll', 'browser_back', 'browser_decline_cookies', 'browser_stop',
  'operate_browser_open', 'operate_browser_search', 'operate_browser_read', 'operate_browser_act', 'open_in_my_browser',
  'get_weather', 'calculate', 'update_plan', 'update_task_outcome', 'request_tools', 'open_app', 'find_skill',
  'image_generate', 'build_scene', 'build_3d_model', 'create_simulation', 'create_design',
]);

/** They say which programs and parts this PC has, or work something out: nothing about the person. What they name may be searched for on the web. */
export const PC_FACT_TOOLS: ReadonlySet<string> = new Set(['pc_capability_inventory', 'installed_programs', 'find_installed_app', 'software_updates', 'system_hardware_telemetry', 'resolve_time', 'money_calculator', 'read_skill']);
const READS_THE_WEB = ['web_research', 'governed_research', 'agent_reach'];
const ownNames = (): string[] => { try { return [os.userInfo().username, os.hostname()]; } catch { return [os.hostname()]; } };

/** Null for a specialist another agent gave work to: its request was written by a model, so the web asks there as before. */
export function publicWebFacts(db: CoreDatabase, input: { conversationId: string | null | undefined; attemptId: string; currentMessage: string }): PublicWebFacts | null {
  const unknown: PublicWebFacts = { personText: input.currentMessage, privateSeen: true };
  try {
    if ((agentScopeForAttempt(db, input.attemptId)?.depth ?? 0) > 0) return null;
    // Earlier turns of the chat are still in front of the model.
    const used = input.conversationId
      ? db.all<{ toolName: string }>('SELECT DISTINCT t.toolName AS toolName FROM tool_invocations t JOIN attempts a ON a.id = t.attemptId JOIN requests r ON r.id = a.requestId WHERE r.conversationId = ? OR a.id = ?', [input.conversationId, input.attemptId])
      : db.all<{ toolName: string }>('SELECT DISTINCT toolName FROM tool_invocations WHERE attemptId = ?', [input.attemptId]);
    const attached = input.conversationId
      ? db.get<{ n: number }>('SELECT COUNT(*) AS n FROM message_attachments ma JOIN conversation_messages m ON m.id = ma.messageId WHERE m.conversationId = ?', [input.conversationId])?.n ?? 0
      : 0;
    return { personText: personText(db, input), privateSeen: attached > 0 || used.some((r) => !PUBLIC_RESULT_TOOLS.has(r.toolName) && !PC_FACT_TOOLS.has(r.toolName)), publicText: publicText(db, input), ownNames: ownNames() };
  } catch { return unknown; }
}

/** What searches of this chat brought, from the journal. Anything that cannot be read is left out: then the card stays. */
function publicText(db: CoreDatabase, input: { conversationId: string | null | undefined; attemptId: string }): string {
  try {
    return db.all<{ t: string | null }>(`SELECT substr(j.resultText, 1, 40000) AS t FROM tool_execution_journal j JOIN tool_invocations t ON t.id = j.invocationId JOIN attempts a ON a.id = t.attemptId JOIN requests r ON r.id = a.requestId
      WHERE t.status = 'succeeded' AND t.toolName IN (${READS_THE_WEB.map(() => '?').join(',')}) AND (r.conversationId = ? OR a.id = ?) ORDER BY t.startedAt DESC LIMIT 30`, [...READS_THE_WEB, input.conversationId ?? '', input.attemptId]).map((x) => x.t ?? '').join('\n');
  } catch { return ''; }
}

function personText(db: CoreDatabase, input: { conversationId: string | null | undefined; currentMessage: string }): string {
  if (!input.conversationId) return input.currentMessage;
  const rows = db.all<{ content: string }>("SELECT content FROM conversation_messages WHERE conversationId = ? AND role = 'user' ORDER BY rowid DESC LIMIT 200", [input.conversationId]);
  return [input.currentMessage, ...rows.map((r) => r.content)].join('\n');
}
