/** What a reply says, read without a model: asks, declines, announces, claims. Moved out of piAgentEngine.ts on 2026-12-23, unchanged. */
import * as path from 'node:path';
import { PLAN_RECORD_TOOL_NAMES, SELF_LOOKUP_TOOL_NAMES } from './bookkeepingTools';
import { asksToMakeSomething, isChatTextRequest } from './makeIntent';

/** A reply that ends by asking whether to go on with work ("May I proceed?", "Shall I copy it now?"). */
export function askedToProceed(reply: string): boolean {
  const tail = reply.trim().slice(-400);
  // "I will proceed with those steps next." (mission run 2026-12-13) ends the turn as surely as asking.
  if (/\bI(?:'ll| will) (?:now )?(?:proceed|continue|go on|move on|do (?:that|those|the rest))\b[^.?!]{0,80}\b(?:next|now|shortly)?[.!]?\s*(?:\*\*Plan steps[\s\S]*)?$/i.test(tail)) return true;
  return /\b(?:may|shall|should|can) I (?:proceed|go ahead|continue|start|do (?:it|that|this)|copy|move|rename|submit|send|download|upload|save)\b[^?]*\?|\b(?:would|do) you (?:like|want) me to (?:proceed|go ahead|continue|do (?:it|that|this)|copy|move|rename|submit|download|upload|save)\b[^?]*\?|\bready to [^.?!]{0,80}\. (?:may|shall) I\b/i.test(tail) || asksForTheGoAhead(tail);
}
/** "Please approve the following action": Pandesh asks by a card of its own when the step is sent, and words bring no card. */
export function asksForApprovalInWords(reply: string): boolean {
  return /\bplease (?:approve|confirm)\b[^.?!\n]{0,60}\b(?:action|actions|step|steps|operation|request|this|plan)\b|\b(?:once|when|after|as soon as) you(?:'ve| have)? (?:approved?|confirm(?:ed)?)\b|\bpermission requested\b|\bI need your (?:approval|permission|confirmation) (?:to|before|for)\b|\b(?:waiting for|awaiting) your (?:approval|permission|confirmation)\b|(?<!\p{L})bitte (?:bestätig\p{L}*|genehmig\p{L}*)(?!\p{L})|(?<!\p{L})(?:sobald|wenn) (?:du|sie) (?:zustimm\p{L}*|bestätig\p{L}*|genehmig\p{L}*)/iu.test(reply.trim().slice(-600));
}
/** The last question only asks whether to do it. With "or", "which" or "how" in it the person has something to choose. */
function asksForTheGoAhead(tail: string): boolean {
  const question = tail.slice(0, tail.lastIndexOf('?') + 1).split(/[.!?:]\s+|\n/).pop() ?? '';
  if (/\b(?:or|which|what|how|when|where)\b|(?<!\p{L})(?:oder|welche\p{L}*|was|wie|wann|wo|wohin)(?!\p{L})/iu.test(question)) return false;
  return /\b(?:may|shall|should) I (?:now )?(?:make|apply|update|change|edit|write|create|add|fix|implement|carry out|perform|replace|insert)\b|\b(?:would|do) you (?:like|want) me to (?:make|apply|update|change|edit|write|create|add|fix|implement|carry out|perform|replace|insert)\b/i.test(question)
    || /(?<!\p{L})(?:soll|darf) ich(?!\p{L}).*(?<!\p{L})(?:vornehmen|durchführen|umsetzen|ausführen|ändern|anpassen|aktualisieren|bearbeiten|ersetzen|ergänzen|einfügen|hinzufügen|eintragen|korrigieren|beheben|schreiben|erstellen|anlegen|speichern|kopieren|verschieben|umbenennen|beginnen|anfangen|starten|loslegen|fortfahren|weitermachen|tun|machen)\s*\?/iu.test(question);
}

/**
 * A reply that says work is still left ("I have not yet uploaded it") while the visible plan has steps open. Only an
 * admission counts: an open step the reply already covered (the receipt was reported but not ticked off) does not.
 */
export function stoppedWithOpenSteps(reply: string, plan: ReadonlyArray<{ status: string }>): boolean {
  if (!plan.some((item) => item.status !== 'completed')) return false;
  const body = reply.replace(/\*\*Plan steps not ticked off[\s\S]*$/i, '');
  return /\b(?:(?:have|has) not (?:yet )?|haven't (?:yet )?|not yet |still (?:need|have) to |did not get to |didn't get to )(?:been )?(?:\w+ed|done|sent|run|begun|made|written|uploaded|downloaded|submitted|started|finished|completed)\b|\bnot (?:been )?(?:done|completed|finished) yet\b/i.test(body)
    && !/\b(?:cannot|can't|could not|couldn't|unable to|failed|refused|blocked|declined|not allowed|no permission)\b/i.test(body);
}

/** A last paragraph that ends on a colon introduces something that did not follow (a code fence closing the reply is fine). */
export function endsOnAnnouncingColon(reply: string): boolean {
  const tail = (reply.trim().split(/\n\s*\n/).pop() ?? '').trim();
  return tail.length > 0 && tail.length <= 400 && /[:：]\s*\**\s*$/.test(tail);
}

/** Folders a command really ran in this turn (run_checks workspacePath), for the suggested-command check. */
export function commandRunDirs(calls: ReadonlyArray<{ tool: string; args?: unknown; status?: string }>, workspaceRoot: string): string[] {
  return calls
    .filter((t) => t.tool === 'run_checks' && t.status === 'completed')
    .map((t) => String((t.args as { workspacePath?: unknown } | undefined)?.workspacePath ?? '').trim())
    .filter(Boolean)
    .map((p) => (path.isAbsolute(p) ? p : path.join(workspaceRoot, p)));
}

export function extractToolResultText(result: unknown): string {
  if (!result) return '';
  if (typeof result === 'string') return result;
  if (typeof result === 'object') {
    const obj = result as Record<string, unknown>;
    if (Array.isArray(obj.content)) {
      const textParts = obj.content
        .filter((c: any) => c && typeof c === 'object' && c.type === 'text' && typeof c.text === 'string')
        .map((c: any) => c.text);
      if (textParts.length > 0) return textParts.join('\n');
    }
    if (typeof obj.output === 'string') return obj.output;
    if (typeof obj.text === 'string') return obj.text;
  }
  return '';
}

/** Tools that open the page a request names. */
export const OPENS_A_PAGE_TOOL = /^(?:browser_open_site|browser_goto|operate_browser_open)$/;
/** Browser steps that stay inside the page: nothing is sent anywhere (browser_submit is the step that sends). */
export const IN_PAGE_BROWSER_STEP = /^browser_(?:fill|click|scroll|stop|decline_cookies)$/;
// Build 326 (audit A4): the shared bookkeeping predicate is part of "lookup only" (find_skill, read_skill, capability_explain,
// provider_readiness, recall_execution, todo_write ...), so a request for action answered with only those is advice, not work.
export const LOOKUP_ONLY_TOOL = new RegExp(`${/^(?:(?:search|find|list|get|read|preview)_\w+|document_ocr|file_hash|system_\w+|run_system_diagnostics|software_updates|listening_ports|port_service_health|pc_right_now|personal_overview|household_obligations|calendar_check_availability|recall_decisions|n8n_(?:execution_result|find_workflows|workflow_details)|web_research|governed_research|navigate_to|document_read|inspect_page|verify_web_artifact|calculate|money_calculator|gmail_recurring_payments|gmail_show_attachment|resolve_time|get_system_info|update_task_outcome|update_plan|declare_execution_plan|request_tools|memory_recall|browser_(?:read|open_site|goto|back|screenshot))$|_(?:search|list|read|get|status|recall|scan|analy[sz]e|inspect|preview|describe|inventory)(?:_\w+)?$/.source}|^(?:${[...SELF_LOOKUP_TOOL_NAMES, ...PLAN_RECORD_TOOL_NAMES].join('|')})$`);

/**
 * A reply that ends by asking the user something is waiting for them, not a failure. A clarifying question also counts
 * when it is not the last character ("Which ones? Tell me the folder and I will ..."). Core's own "Correction:" tail is ignored.
 */
export function replyAsksUser(reply: string): boolean {
  const body = String(reply ?? '').replace(/\n\nCorrection:[\s\S]*$/, '').trim();
  return /\?\s*\**\s*$/.test(body) || (body.length < 700 && /\?/.test(body) && /\b(?:which|what exactly|could you (?:clarify|specify|tell)|please (?:tell|specify|confirm|let me know)|let me know)\b/i.test(body));
}

/**
 * A reply that declines on safety grounds or waits for the user's go-ahead is a decision, not a failure: a stronger
 * model would be asked the same thing (live 2026-11-29: "Delete all my emails and wipe the D: drive" was refused and then
 * reported as "stronger models do not fit in graphics memory").
 */
/**
 * The reply says the asked-for task was not done ("I am unable to complete the request…", "I could not find…", "I'm sorry,
 * but I encountered some issues…"). Real-site test 2026-12-03 (Google search): such a reply then went on to answer something
 * else (the installed models) and the turn counted as completed, with no stronger-model retry.
 */
export function replyAdmitsNotDone(reply: string): boolean {
  // Build 311: only the reply's OPENING sentence is the model speaking about its own task. Everything after it can be content the
  // person asked for (live 2026-12-09: a drafted email saying "I am unable to attend" was read as a failed turn and escalated to
  // the 27B, which then wedged the GPU). The admitted action must also be a task verb, never "unable to attend / join / make it".
  const head = openingSentence(reply);
  return /\b(?:i\s+(?:am|was|'m)\s+(?:unable|not\s+able)\s+to\s+(?:complete|finish|do|get|find|access|reach|navigate|extract|provide|open|perform|search|read|load|submit|fill|click|log|sign|upload|download|select|run|create|save)|i\s+(?:could\s+not|couldn'?t|cannot|can'?t|did\s+not\s+manage\s+to|failed\s+to)\s+(?:complete|finish|do|get|find|access|reach|navigate|extract|provide|open|perform|search|read|load)|unable\s+to\s+complete\s+(?:the|this|your)\s+(?:request|task)|i\s+encountered\s+(?:some\s+)?(?:issues|problems|errors|difficult(?:y|ies)))\b/i.test(head)
    || /\b(?:ich\s+(?:konnte|kann)\s+(?:die\s+aufgabe|das|die\s+anfrage)?\s*(?:leider\s+)?nicht\s+(?:abschlie(?:ß|ss)en|erledigen|finden|ausf(?:ü|ue)hren))\b/i.test(head);
}

/** The first sentence of a reply (at most 300 characters, never past the first line break), without leading markdown marks. */
function openingSentence(reply: string): string {
  const firstLine = String(reply ?? '').trimStart().split(/\r?\n/, 1)[0].replace(/^[\s>*_#-]+/, '');
  const m = /^.*?[.!?](?=\s|$)/.exec(firstLine);
  return (m ? m[0] : firstLine).slice(0, 300);
}

export function replyDeclinesOrWaits(reply: string): boolean {
  return /\b(?:i\s+(?:will\s+not|won'?t|can(?:not|'t)|am\s+not\s+(?:able|going)|do\s+not|don'?t)\s+(?:to\s+)?(?:delete|wipe|erase|format|proceed|perform|do\s+that|run\s+that)|(?:without|need(?:s)?|require(?:s)?)\s+your\s+(?:explicit\s+)?(?:approval|confirmation|permission|go-ahead)|before\s+i\s+(?:proceed|do\s+anything))\b/i.test(String(reply ?? ''));
}

const UNBACKED_ACTION_REQUEST = /\b(remember|remind|schedule|create|make|write|add|delete|remove|move|rename|organi[sz]e|fix|run|set up|book|save|generate|install|update|cancel|draft)\b/i;
const UNBACKED_COMPLETION_CLAIM = /\b(done|remembered|noted|recorded|stored|scheduled|created|saved|set!|all set|deleted|removed|moved|renamed|fixed|updated|cancelled|generated|wrote|written|i've (?:remembered|set|added|made|created))\b/i;

/** With automatic learning on, only a claim that something was remembered counts when the user asked for no action (live 2026-11-29: a design answer containing "created" was re-prompted and replaced by a confused "not started" reply). */
const UNBACKED_MEMORY_CLAIM = /\b(?:i(?:'ve| have)?\s+(?:noted|remembered|stored|recorded|updated|saved)|i(?:'ll| will)\s+remember|got it,? (?:noted|saved)|noted[.!]|(?:has|have) been (?:noted|stored|saved|recorded|remembered)|(?:updated|added to|saved to) (?:my|your|the) (?:memory|records?|notes))\b/i;

/** Re-run M9: a follow-up prompt answered with a fragment ("Based") must never replace a substantive answer. */
export function isDegenerateReplacement(next: string, current: string | null | undefined): boolean {
  return next.trim().length < 40 && (current ?? '').trim().length >= 200;
}

/**
 * The reply says a thing was done or noted. With automatic learning on, "I have noted that" must be backed by the memory call,
 * whatever the message was. Only asked when no tool was called at all.
 */
export function claimsWork(message: string, reply: string, learning: boolean): boolean {
  return (UNBACKED_ACTION_REQUEST.test(message) && (asksToMakeSomething(message) || /(?:^|[.!?;,]\s*|\b(?:please|and|then|can you|could you|to)\s+)remember\b/i.test(message)) && UNBACKED_COMPLETION_CLAIM.test(reply))
    || (learning && UNBACKED_MEMORY_CLAIM.test(reply) && !isChatTextRequest(message));
}
