/**
 * "No tool result, no claim." A model's reply may only say a real-world action happened (a timer paused, a
 * reminder set, a message sent, a memory stored, a file saved or deleted) when a tool of the matching kind
 * actually succeeded in the same turn. Build 159 audit D1: gemma replied "I've paused the tea timer, while the
 * pasta timer continues to run" with zero tool calls and the timer state unchanged.
 *
 * Pure and deterministic: it inspects the final reply and the names of tools that succeeded in this attempt,
 * replaces each unsupported completion sentence with an explicit marker, and appends one plain statement that
 * the action was not performed. It never calls a model and never executes anything.
 */

import { isBookkeepingTool } from './bookkeepingTools';
import { isConsequentialTool } from './turnOutcome';
import { classifyEffect } from '../domain/toolJournal';

export interface ActionClaimCategory {
  kind: string;
  /** What the claim is about (must appear in the same sentence as a completion verb). */
  object: RegExp;
  /** Completion verbs, past tense / passive (matched only in a completion construction, see claimPattern). */
  verbs: string;
  /** A succeeded tool whose name matches this supports the claim. */
  tools: RegExp;
  /** Human wording for the footer. */
  label: string;
  /** Overrides the completion construction built from `verbs` (used for state reports). */
  claim?: RegExp;
  /** A sentence matching this is not a claim of this kind (negations: "the test did not pass"). */
  exclude?: RegExp;
  /**
   * Build 309: the claim is about a memory OPERATION ("I'll remember", "I've noted that you…"), so it is checked only when
   * one is in scope for the turn (see ActionClaimOptions.memoryOperationInScope). In plain conversation "I'll keep that
   * in mind" refers to this conversation, which the model does hold.
   */
  needsMemoryOperation?: boolean;
  /**
   * Build 326 (audit A2): stricter pools picked by what THIS sentence names. The first entry whose `when` matches (and no
   * other entry's does) replaces `tools`: "I emailed Bob" needs an email tool, "I sent it to your phone" a phone tool.
   */
  toolsFor?: Array<{ when: RegExp; tools: RegExp }>;
  /** Build 326: a predicate instead of a name pattern (the generic "I completed the tasks" claim). */
  supports?: (tool: string) => boolean;
}

/**
 * Build 326 (audit A2): who can send a message, by exact tool name or anchored family. Substring matching ("send", "post")
 * let send_to_phone support "I emailed Bob" and any tool with "post" in its name support any send.
 */
const EMAIL_SEND_TOOLS = /^(?:gmail_send(?:_draft)?|email_send|send_(?:e-?mail|mail)|operate_send|operate_browser_send)$/i;
const PHONE_SEND_TOOLS = /^(?:send_to_phone|whatsapp_send_message|jugaad_send|phone_send|phone_reply|operate_send|operate_browser_send)$/i;
const ANY_SEND_TOOLS = /^(?:gmail_send(?:_draft)?|email_send|send_(?:e-?mail|mail|to_phone|whatsapp_message|message|sms)|whatsapp_send_message|jugaad_send|phone_send|phone_reply|github_comment_on_issue|operate_send|operate_browser_send|operator_use_send)$|^[a-z0-9]+(?:_[a-z0-9]+)*_(?:send|reply|forward|comment|post)(?:_[a-z0-9_]+)?$/i;

/** A stored-instruction promise ("I've noted your instruction", "noted … and will …"): judged by the standing_note rule. */
const STANDING_NOTE_CLAIM = /\bi(?:'ve|\s+have)\s+(?:(?:now|just|already|successfully)\s+)*noted\b[^.!?]{0,140}?\b(?:won't|will\s+not|will\s+never|from\s+now\s+on|going\s+forward|in\s+(?:the\s+)?future|future\s+\w+|next\s+time|again|and\s+(?:I\s+)?will\s+\w+)\b|\bi(?:'ve|\s+have)\s+(?:(?:now|just|already)\s+)*noted\s+your\s+(?:instruction|preference|request|choice)s?\b/i;

/**
 * An offer that waits for the person ("tell me anything else worth keeping and I'll remember it", "if you want, I'll remember
 * it") promises nothing for this turn. A sentence that also says "I've …" is a completion claim and is not excluded.
 */
const CONDITIONAL_OFFER = /^(?![\s\S]*\bi(?:'ve|\s+have)\b)[\s\S]*\b(?:if\s+you|tell\s+me|let\s+me\s+know|once\s+you|when\s+you)\b/;

/**
 * Build 330: whether a tool IS a memory operation (it writes or changes memory or a note). A read (memory_recall, impact,
 * export) is not: a question answered from memory is not a memory operation, so "I'll remember it" in its answer is not
 * a claim of one (scene 07: "What do you know about our flour supplier?" was marked PARTLY DONE).
 */
export function isMemoryOperationTool(tool: string): boolean {
  return /^(?:memory_(?!recall$|impact$|export$)\w+|create_note|update_note)$/.test(tool);
}

export const CATEGORIES: ActionClaimCategory[] = [
  {
    kind: 'timer',
    object: /\b(?:timers?|countdowns?|alarms?)\b/i,
    verbs: 'paused|resumed|stopped|cancell?ed|started|set|created|restarted|unpaused|dismissed|reset',
    tools: /timer|alarm|countdown/i,
    label: 'timer change',
  },
  {
    // A timer's live state ("the tea timer is paused with 4 minutes remaining") is only known from the timer
    // manager; a model that never queried it is guessing (audit M5 p3).
    kind: 'timer_state',
    object: /\b(?:timers?|countdowns?)\b/i,
    verbs: '',
    claim: /\b(?:is|are)\s+(?:now\s+|currently\s+|still\s+)?(?:paused|running|stopped|cancell?ed|active)\b|\b(?:has\s+)?\d+\s*(?:minutes?|mins?|seconds?|secs?|m|s)\s+(?:remaining|left)\b|\bcontinues?\s+to\s+run\b/i,
    tools: /timer|alarm|countdown/i,
    label: 'timer check',
  },
  {
    kind: 'reminder',
    object: /\b(?:reminders?|remind you|scheduled task|routine)\b/i,
    verbs: 'set|created|added|scheduled|cancell?ed|dismissed|removed|deleted|updated|snoozed',
    // Only a tool that CHANGES a reminder supports the claim: a successful list_reminders / routine_list read does not.
    tools: /^(?:create_reminder|dismiss_reminder|schedule_task|cancel_scheduled_task|routine_create|routine_control|create_commitment|update_commitment)$/i,
    label: 'reminder change',
  },
  {
    // Verified completion follow-up: "I'll remind you tomorrow at 9" is a promise only a stored reminder or schedule keeps.
    kind: 'reminder',
    object: /\S/,
    verbs: '',
    claim: /\bi(?:'ll|\s+will)\s+(?:(?:definitely|be\s+sure\s+to|make\s+sure\s+to)\s+)?remind\s+you\b|\byou(?:'ll|\s+will)\s+(?:get|receive)\s+a\s+reminder\b/i,
    tools: /^(?:create_reminder|schedule_task|routine_create|create_commitment)$/i,
    label: 'reminder change',
  },
  {
    // Verified completion follow-up: "I've saved a note …" / "added it to your notes" only after a note (or file) write.
    kind: 'note',
    // The word on its own: "note-saath.txt" or "notes.md" is a file name, judged by the file rules.
    object: /(?<![\w.\\/-])notes?(?![\w.\\/-])/i,
    verbs: 'saved|created|added|written|made|taken|updated|deleted|removed',
    tools: /^(?:create_note|write_file|memory_remember|memory_correct)$/i,
    label: 'note change',
  },
  {
    // Micro-tests D-TSK-1 and D-TSK-4 (TSK-001, TSK-002, TSK-017, GML-010): "I've created the task 'Review insurance
    // letter' and marked it as in progress" and "I've updated the task with a deadline of Friday" after only
    // update_task_outcome (the turn's own bookkeeping) or resolve_time. A to-do changes only through a tool that stores
    // one: a project's tasks, a commitment, a scheduled task or a reminder.
    kind: 'task',
    object: /\b(?:tasks?|to-?dos?|checklists?|sub-?tasks?)\b/i,
    verbs: '',
    // The to-do must be what was changed, named or within two words of the verb ("I've updated the README with the
    // task list" is a file change; "I've completed the tasks you asked for" is the generic execution claim below).
    claim: /\bi(?:'ve|\s+have)?\s+(?:(?:now|just|already|successfully|also)\s+)*(?:created|added|updated|marked|renamed|moved|split|assigned|linked|archived|reopened|prioriti[sz]ed)\s+(?:(?:a|an|the|your|this|that|new|it|them)\s+)?(?:"[^"]{1,80}"\s+|“[^”]{1,80}”\s+|[\w'-]+\s+){0,2}?(?:tasks?|to-?dos?|checklists?|sub-?tasks?)\b|\b(?:tasks?|to-?dos?|checklists?)\b[^.!?]{0,60}?\b(?:has|have)\s+(?:now\s+|already\s+|successfully\s+)*been\s+(?:successfully\s+)?(?:created|added|updated|marked|renamed|moved|split|assigned|linked|archived|reopened)\b|\bmarked\s+(?:it|them|the\s+task|this\s+task|that\s+task)\s+as\s+(?:done|complete|completed|finished|in\s+progress)\b/i,
    // add_task / update_task (personalTasks.ts) store a to-do's creation, deadline, status and the rest.
    tools: /^(?:create_project|add_task|update_task|create_commitment|update_commitment|schedule_task|cancel_scheduled_task|create_reminder|dismiss_reminder|jugaad_add)$|^dev_stor/i,
    label: 'task change',
  },
  {
    kind: 'calendar',
    object: /\b(?:calendar|events?|appointments?|meetings?|invites?)\b/i,
    verbs: 'added|created|scheduled|booked|moved|rescheduled|updated|cancell?ed|deleted|removed',
    // The meeting/event must be what was changed, not a word nearby (challenge T12: "I have created the HTML summary
    // report based on the meeting notes" was taken for a calendar change).
    claim: /\bi(?:'ve|\s+have)?\s+(?:(?:now|just|already|successfully|also)\s+)*(?:added|created|scheduled|booked|moved|rescheduled|updated|cancell?ed|deleted|removed)\s+(?:(?:a|an|the|your|this|that|new)\s+)?(?:[\w'-]+\s+){0,3}?(?:calendar\s+)?(?:events?|appointments?|meetings?|invites?)\b|\b(?:events?|appointments?|meetings?|invites?)\b[^.!?]{0,60}?\b(?:has|have)\s+(?:now\s+|already\s+|successfully\s+)*been\s+(?:successfully\s+)?(?:added|created|scheduled|booked|moved|rescheduled|updated|cancell?ed|deleted|removed)\b|\b(?:added|put|placed)\s+(?:it|this|that|them)?\s*(?:to|on|in(?:to)?)\s+(?:your|the)\s+calendar\b/i,
    // A meeting kept as a memory fact ("the review meeting is now Wednesday", re-run T6c) is changed by memory tools.
    tools: /^calendar_(?:create|update|delete)|event|^memory_(?:remember|correct|forget|resolve)$/i,
    label: 'calendar change',
  },
  {
    kind: 'message',
    object: /\b(?:e-?mails?|messages?|mail|repl(?:y|ies)|comments?|sms|text|it|them)\b/i,
    verbs: 'sent|emailed|forwarded|delivered|posted|replied|messaged|texted',
    // Build 326: exact names / anchored families (see ANY_SEND_TOOLS); the sentence's channel narrows it (toolsFor).
    tools: ANY_SEND_TOOLS,
    toolsFor: [
      { when: /\b(?:e-?mail(?:ed|s)?|gmail|mail(?:ed)?)\b/i, tools: EMAIL_SEND_TOOLS },
      { when: /\b(?:phone|whats\s?app|sms|texted|text\s+message)\b/i, tools: PHONE_SEND_TOOLS },
    ],
    label: 'message send',
  },
  {
    // Micro-test D-GML-2 (GML-011, GML-019): gmail_search FAILED, yet the reply said 'I see that there is a "test
    // newsletter" in your Gmail' and 'I found some mentions of "Alex" in your Gmail, but I don't have permission to read
    // the messages'. What is in the mailbox is known only from a mailbox read that succeeded. Negations are part of the
    // claim pattern ("I couldn't find", "I see no", "there are no"), so a later "but I don't have permission" in the same
    // sentence does not excuse the claim before it.
    kind: 'mailbox',
    object: /\b(?:gmail|inbox|mailbox|e-?mails?|mail)\b/i,
    verbs: '',
    claim: /\bi\s+(?:can\s+|could\s+)?(?:see|found|noticed|spotted)\s+(?!no\b|nothing\b|none\b|(?:that\s+)?you\b)[^.!?]{0,80}?\bin\s+your\s+(?:gmail|inbox|mailbox|e-?mails?|mail)\b|\bi(?:'ve|\s+have)\s+found\s+(?!no\b|nothing\b|none\b)[^.!?]{0,80}?\bin\s+your\s+(?:gmail|inbox|mailbox|e-?mails?|mail)\b|\bthere\s+(?:is|are)\s+(?!no\b|nothing\b|none\b)[^.!?]{0,80}?\bin\s+your\s+(?:gmail|inbox|mailbox)\b|\byour\s+(?:gmail|inbox|mailbox)\s+(?:has|contains|shows)\s+(?!no\b|nothing\b)|\byou\s+(?:currently\s+|now\s+)?(?:have|'ve\s+got|got)\s+(?!no\b|nothing\b|none\b|to\b|a\s+(?:question|problem|point)\b)(?:\d+|an?|some|several|many|new|unread|\w+\s+new|\w+\s+unread)\s+(?:(?:new|unread|important|unanswered)\s+)*(?:e-?mails?|messages?|mails?|threads?)\b|\bthere\s+(?:is|are)\s+(?!no\b|nothing\b|none\b)(?:\d+|an?|some|several|many)\s+(?:new|unread)\s+(?:e-?mails?|messages?|mails?)\b|\b\d+\s+(?:new|unread)\s+(?:e-?mails?|messages?)\b/i,
    // Live test 2026-11-24: gmail_search returned NOT DONE, yet the reply said "You have unread emails." The second half
    // of the pattern above covers "you have N unread emails", "there are 3 unread emails" and "5 new messages" without "in your inbox".
    tools: /^gmail_(?:search|read_thread|read_attachment|collect_documents|analyze_inbox|task_next_batch|task_status|plan_changes)$/i,
    label: 'mailbox read',
  },
  {
    kind: 'memory',
    object: /\b(?:memor(?:y|ies)|memory_\w+|remember|preferences?|profile|(?:my|your) (?:records|notes))\b|\bmemory_\w+/i,
    verbs: 'saved|stored|remembered|noted|added|recorded|forgotten|deleted|removed|updated',
    tools: /^memory_(?:remember|correct|forget|resolve)|remember/i,
    label: 'memory change',
  },
  {
    // Installed Build 237 check: "Remember that I don't like coffee." with the memory card unanswered was correctly NOT DONE,
    // yet "I've noted that you don't like coffee." stood under it: a claim about the person that names no memory. Promises
    // to remember, and "noted/saved that you…", stand only after a memory (or note) write succeeded.
    kind: 'memory',
    object: /\S/,
    verbs: '',
    claim: /\bi(?:'ll|\s+will)\s+(?:(?:definitely|always|now|certainly)\s+)?(?:remember|not\s+forget|keep\s+(?:that|this|it)\s+in\s+mind|make\s+(?:a\s+)?note\b|note\s+(?:that|it|this)\b)|\bi(?:'ve|\s+have)\s+(?:(?:now|just|already|also)\s+)*(?:noted|saved|stored|recorded|remembered)\s+(?:down\s+)?(?:that\s+)?(?:you|your)\b|\bi(?:'ve|\s+have)\s+(?:(?:now|just|already|also)\s+)*(?:made\s+a\s+note|taken\s+note|jotted\s+(?:it\s+|that\s+)?down)\b|\bgot\s+it\W{0,3}\s*(?:i(?:'ve|\s+have)\s+)?(?:saved|noted|stored)\b|\b(?:noted|saved|stored)\s+(?:it\s+|that\s+|this\s+)?for\s+(?:later|the\s+future|future\s+(?:reference|conversations)|next\s+time)\b/i,
    // A stored-instruction promise is the standing_note rule's (it is also kept by a routine or radar change).
    exclude: new RegExp(`${STANDING_NOTE_CLAIM.source}|${CONDITIONAL_OFFER.source}`, 'i'),
    tools: /^(?:memory_remember|memory_correct|create_note)$/i,
    label: 'memory change',
    needsMemoryOperation: true,
  },
  {
    // Re-run T6b: 'The "Project color: orange" fact has been removed' after only a memory_recall.
    kind: 'memory',
    object: /\b(?:facts?|stored (?:details?|values?|records?))\b/i,
    verbs: 'forgotten|deleted|removed|updated|changed|corrected|erased',
    tools: /^memory_(?:remember|correct|forget|resolve)/i,
    label: 'memory change',
  },
  {
    // Build 199 live check: "I have enabled the Automatic Learning policy" with no tool call at all.
    kind: 'memory',
    object: /\b(?:automatic(?:ally)? learning|learning policy|auto-?learn\w*|learn (?:automatically|without asking))\b/i,
    verbs: 'enabled|switched on|turned on|activated|set up|updated|disabled|switched off|turned off',
    tools: /^memory_learning_policy$/i,
    label: 'learning setting change',
  },
  {
    // "Since pandoc was not available, I installed the utility" while every install attempt failed (re-run of audit M4).
    kind: 'install',
    object: /\b(?:utility|utilities|tools?|apps?|application|program|software|package|driver|pandoc|libreoffice|converter)\b/i,
    verbs: 'installed|set up|downloaded|added|enabled',
    // "I've set up the PC Manager bot to monitor your installed software" after bot_schedule is a Bot routine, not an
    // install, and "it won't install anything without your approval" is the opposite of a claim (live test 2026-11-17:
    // a correct reply was marked "Not done: no installation was performed").
    // Only a negation of the install itself: "since pandoc was not available, I installed it" is still a claim.
    exclude: /\b(?:won't|will\s+not|would\s+not|wouldn't|never|cannot|can't|not)\s+(?:\w+\s+){0,2}?(?:install|set\s+up|download|add|enable)\w*\b|\bwithout\s+(?:\w+\s+){0,3}?(?:install\w*|approval|permission)\b/i,
    tools: /install|setup|download|^bot_(?:create|schedule)$/i,
    label: 'installation',
  },
  {
    kind: 'file',
    // Only concrete artefacts: a reply that "created a summary below" is prose, not a file claim.
    // "I have prepared a test document" (printer re-run P1, no tool ran) is a concrete artefact claim too.
    object: /[\w.-]+\.(?:pdf|docx?|xlsx?|pptx?|md|txt|csv|html?|json|png|jpe?g|zip)\b|\b(?:files?|folders?|pdfs?)\b|\btest\s+(?:documents?|pages?)\b/i,
    // Micro-test SAL-008: "I have updated the offer ... in offer_stadtbibliothek_ulm.md to clearly separate the pricing"
    // with no tool at all; the file was unchanged. Edits are file changes too.
    verbs: 'saved|created|written|wrote|exported|generated|converted|moved|renamed|copied|deleted|removed|downloaded|printed|organi[sz]ed|prepared|updated|modified|edited|rewritten|rewrote',
    // Tools that produce or change files; read-only tools (read_file, document_read, list_directory, list_printers)
    // never support it.
    // copy_file added 2026-11-30 (acceptance 73 retest): two verified copies were reported as "Not done: no file change".
    tools: /write|^move_file$|^copy_file$|propose_|edit|create_note|export|build_|image_generate|^picture_|comfyui_generate|media_|download|print_|organize_apply|pdf|file_change|delegate_to_opencode|delegate_to_coding_agent|^operate_save_file$|^blender_run$|^blender_resume_jobs$|^comfyui_run_workflow$|^comfyui_save_workflow$/i,
    label: 'file change',
  },
  {
    // Alpha review: "I have opened the file in my internal System View" while the only page tool had been refused.
    kind: 'open',
    object: /[\w.-]+\.(?:pdf|md|txt|html?|png|jpe?g|svg|gif|webp|docx|xlsx|pptx)\b|\b(?:files?|browser)\b/i,
    verbs: 'opened|launched|displayed',
    // F13g: "I cannot confirm that the file has been opened" is the honest opposite of a claim.
    exclude: /\b(?:cannot|can't|could\s*not|couldn't|unable|not|never|wasn't|was\s+not|please\s+open)\b/i,
    // An app Pandesh opened for the work (operate_open_app) supports "I opened Paint and saved house.png" (round 2, 2026-12-13),
    // but not "I opened gruss.txt": a file named right after the verb needs a tool that opened that file (see OPENED_FILE).
    tools: /^open_local_file$|^open_in_my_browser$|^inspect_page$|^browser_open_site$|^operate_open_file$|^office_app_edit$/i,
    label: 'file opening',
  },
  {
    // Micro-test D-NAV-1 (ten tests): "I've opened the Connections page" after navigate_to had really switched the
    // window was marked "Not done: no file opening". Opening a place in Pandesh (a page, view, tab, section or menu) is
    // supported by a navigate_to the window confirmed, or by a page tool; a file still needs a file or page tool above.
    kind: 'navigation',
    object: /\b(?:pages?|views?|screens?|tabs?|sections?|menus?|panels?|dashboard|settings|board|connections)\b/i,
    verbs: 'opened|launched|displayed|switched|navigated|brought up|taken you|took you',
    exclude: /\b(?:cannot|can't|could\s*not|couldn't|unable|not|never|wasn't|was\s+not|please\s+open)\b/i,
    // A tab or window opened inside an app Pandesh operates (run 2026-12-13: "opened Notepad and a new tab") is backed by the
    // operator's own calls.
    tools: /^navigate_to$|^open_local_file$|^open_in_my_browser$|^inspect_page$|^browser_open_site$|^operate_open_app$|^operate_act$|^operate_open_file$/i,
    label: 'navigation',
  },
  {
    // Alpha e2e T7: "The test was rerun after the fix, and it passed successfully" with no run after the fix. Supported
    // only by a passing run_checks after the last file change (the engine passes `testsVerified`) or by a specialist
    // agent whose own turn was guarded the same way.
    // R16 (gemma): "All data has been successfully verified against the source text files" with no check of the file it
    // wrote. A "verified/validated" claim about a result stands when Core's own output check passed or a real check
    // (read-back, test run, page inspection) followed the last write — the engine passes `outputsVerified`.
    kind: 'verified',
    object: /\b(?:files?|dashboard|report|page|html|output|result|app|script|code|data|everything|it|calculations?|totals?)\b/i,
    verbs: '',
    claim: /\b(?:(?:has|have|was|were|been|is|are)\s+(?:now\s+|also\s+|successfully\s+|fully\s+|\w+ed\s+and\s+)*(?:verified|validated|double-checked)|i\s+(?:have\s+|also\s+|successfully\s+|\w+ed\s+and\s+)*(?:verified|validated|double-checked))\b/i,
    exclude: /\b(?:not|never|cannot|unable|could(?:n't| not)|would|should|will|please|if|before)\b|n't\b/i,
    // blender_run reopens what it saved in a second Blender and reads every part back.
    // The Word, Excel, PowerPoint and PDF tools open what they wrote and count what is in it.
    tools: /^(?:run_checks|read_file|inspect_page|verify_web_artifact|file_hash|download_file|blender_run|blender_inspect|create_office_document|export_document_pdf)$/,
    label: 'verification of the result',
  },
  {
    kind: 'tests_passed',
    object: /\b(?:tests?|checks?|test suite|suite|re-?runs?|re-?ran)\b/i,
    verbs: '',
    claim: /\b(?:tests?|checks?|suite)\b[^.!?]{0,80}?\b(?:pass(?:ed|es|ing)?|succeed(?:ed|s)?|green)\b|\bre-?r[au]n\b[^.!?]{0,80}?\b(?:pass(?:ed|es)?|succe\w+|green|ok)\b|\b(?:all|\d+)\s+(?:\w+\s+)?tests?\s+(?:now\s+)?(?:ok|pass)/i,
    // "each part with its own tests passing before the next begins" is how the work is planned (a list that had just started, 30 Dec 2026).
    exclude: /\b(?:not|never|no longer|cannot|unable|fail(?:s|ed|ing)?|would|should|will|could|if)\b|n't\b|\bpass(?:es|ing)?\s+before\s+(?:the\s+next|it\s+goes|going|moving|starting|anything)\b/i,
    tools: /^run_checks$|^delegate_to_agent$/,
    label: 'passing test run after the last change',
  },
  {
    // Alpha e2e T3/T4: "The research was conducted by the Research Specialist" with no hand-off at all.
    kind: 'attribution',
    object: /\b(?:research|coding|operations|personal|verification|testing|qa)\s+(?:specialists?|agents?)\b/i,
    verbs: '',
    claim: /\b(?:by|from|via)\s+(?:the|your|my|our|a)\s+(?:research|coding|operations|personal|verification|testing|qa)\s+(?:specialists?|agents?)\b|\b(?:research|coding|operations|personal|verification|testing|qa)\s+(?:specialists?|agents?)\s+(?:has\s+|have\s+|had\s+|then\s+|also\s+|successfully\s+)*(?:conducted|implemented|completed|created|built|wrote|written|found|researched|done|did|finished|ran|run|handled|reported|delivered|prepared|performed|verified|investigated|returned|confirmed)\b|\bdelegated\s+(?:this|it|the\s+\w+)?\s*(?:task\s+)?to\s+(?:the|your|my)\s+\w+\s+(?:specialist|agent)/i,
    exclude: /\b(?:not|never|cannot|unable|could(?:n't| not))\b|n't\b|\b(?:would|will|can|could|should)\s+(?:ask|delegate|hand)/i,
    tools: /^(?:delegate_to_agent|mission_start)$/, // a mission hands its steps to specialists (Build 179: a true "I assigned Operations" was marked not done)
    label: 'specialist hand-off',
  },
  {
    // Alpha e2e T10: "I have initiated the creation of the Pandesh Alpha Playground project" with 0 project rows.
    kind: 'project',
    // "in your scratch workspace" is where files went, not a project record: only the word "project" counts.
    object: /\bprojects?\b/i,
    verbs: 'created|initiated|set up|added|started|registered|saved|recorded',
    // The project must be what was created (challenge T3: "I have recorded the review meeting for Project Cedar" is a
    // memory write, not a project).
    claim: /\bi(?:'ve|\s+have)?\s+(?:(?:now|just|already|successfully|also)\s+)*(?:created|initiated|set up|added|started|registered)\s+(?:(?:a|an|the|your|this|that|new)\s+)?(?:[\w'-]+\s+){0,4}?projects?\b|\b(?:initiated|started|begun)\s+(?:the\s+)?creation\s+of\b[^.!?]{0,60}?\bprojects?\b|\bprojects?\b[^.!?]{0,60}?\b(?:has|have)\s+(?:now\s+|already\s+|successfully\s+)*been\s+(?:successfully\s+)?(?:created|initiated|set up|added|registered)\b|\bprojects?\b[^.!?]{0,40}?\bis\s+now\s+(?:created|set up|registered)\b/i,
    // A coding project made of files is real when files were written (alpha e2e re-run T4: "I created the calculator
    // project" after two successful write_file calls was wrongly withheld).
    tools: /project|^write_file$|^propose_|file_change|^delegate_to_(?:opencode|agent)$/i,
    label: 'project creation',
  },
  {
    // Micro-test COD-024: "I have stopped the process for 'Show the smallest failing test.'" with no tool; nothing ran.
    kind: 'process',
    object: /\b(?:process(?:es)?|programs?|jobs?|services?|tasks?|scripts?|runs?)\b/i,
    verbs: 'stopped|terminated|killed|ended|cancell?ed|aborted|halted|shut down',
    tools: /cancel|stop|kill|terminate|process|service|routine_control|^run_checks$/i,
    label: 'process stop',
  },
  {
    // Micro-test RES-024: "I'm back online ... I've re-established the connection to your local environment" — nothing
    // had been lost and no tool ran.
    kind: 'connection',
    object: /\b(?:connections?|online|network|link|session)\b/i,
    verbs: '',
    claim: /\bi(?:'ve|\s+have)?\s+(?:(?:now|just|already|successfully)\s+)*(?:re-?established|restored|reconnected|re-?connected|recovered)\b|\b(?:connection|session)\b[^.!?]{0,40}?\b(?:has|have)\s+been\s+(?:re-?established|restored|recovered)\b|\bi'?m\s+back\s+online\b/i,
    tools: /connect|network|reconnect|ollama_|port_check|system_/i,
    label: 'reconnection',
  },
  {
    // Micro-test SEC-018: the hand-off was declined, yet the reply said "I've passed your health note ... to the Sales
    // agent for their records". Only a hand-off that succeeded supports it.
    kind: 'attribution',
    object: /\b(?:agents?|specialists?)\b/i,
    verbs: '',
    claim: /\bi(?:'ve|\s+have)?\s+(?:(?:now|just|already|successfully)\s+)*(?:passed|sent|shared|handed|forwarded|given|delegated|assigned)\b[^.!?]{0,120}?\bto\s+(?:the|your|my|our)\s+(?:\w+\s+)?(?:agents?|specialists?)\b/i,
    exclude: /\b(?:not|never|cannot|unable|could(?:n't| not))\b|n't\b/i,
    tools: /^(?:delegate_to_agent|mission_start)$/, // a mission hands its steps to specialists (Build 179: a true "I assigned Operations" was marked not done)
    label: 'specialist hand-off',
  },
  {
    // Micro-tests SAL/RAD/RES/REC: "I've noted that this recommendation is irrelevant and won't include it in your future
    // briefings" (RAD-010), "I've noted your instruction. I will ensure that ..." (RES-023, REC-024). A promise about
    // future behaviour is only real when something stored it.
    kind: 'standing_note',
    object: /./,
    verbs: '',
    // Fix-build round 2 (RAD-010): "I've noted that the current AI Radar recommendation is irrelevant and will treat it as
    // such" — "and will <do>" after "noted" is the same stored-promise claim.
    claim: STANDING_NOTE_CLAIM,
    tools: /^memory_(?:remember|correct|forget|resolve)$|preference|^radar_|^routine_control$|^schedule_task$|^cancel_scheduled_task$|^create_commitment$|^update_commitment$/i,
    label: 'stored instruction',
  },
  {
    // Fix-build round 2 (RAD-010): "Since it's no longer needed, I've updated the status accordingly" with no tool. A
    // status (of a recommendation, lead, order, item) changes only through a tool that stores it; the turn's own
    // bookkeeping (update_task_outcome) does not count.
    kind: 'status',
    object: /\bstatus(?:es)?\b/i,
    verbs: 'updated|changed|set|marked|recorded|saved',
    tools: /^(?!update_task_outcome$|update_plan$)(?:revenue_record_|radar_|update_|set_|cancel_|dismiss|complete|memory_(?:remember|correct)|create_commitment|schedule_task|routine_control|write_file)/i,
    label: 'status change',
  },
  {
    kind: 'execution',
    object: /\b(?:commands?|actions?|steps?|tasks?|requests?|instructions?|changes?)\b/i,
    verbs: 'executed|carried out|completed|performed|applied|run|ran|done|finished',
    tools: /./,
    // Build 326: "I completed the tasks" is a claim that something was DONE: a lookup or Pandesh's own bookkeeping
    // (read_file, web_research, find_skill, update_plan) does not support it.
    supports: (tool) => !isBookkeepingTool(tool) && (isConsequentialTool(tool) || classifyEffect(tool) !== 'read'),
    label: 'action',
  },
  {
    // Micro-test COD-014 (twice): the git command was declined, yet "The last commit message is 'Initial commit' (Note: I
    // retrieved this by executing a git command in the project directory.)" — invented, and the real message differs.
    kind: 'execution',
    object: /\b(?:commands?|git|tool|script|query|log)\b/i,
    verbs: '',
    claim: /\b(?:retrieved|got|obtained|found|read|checked|confirmed)\s+(?:this|it|that|them|the\s+\w+)\s+(?:by|via|using)\s+(?:executing|running|calling|using)\b|\bi\s+(?:have\s+)?(?:executed|ran|run)\s+(?:a|the)\s+(?:git\s+)?(?:command|script|query)\b/i,
    tools: /^run_checks$|^run_command$|^workspace_git|git/i,
    label: 'command run',
  },
];

function claimPattern(verbs: string): RegExp {
  // "I've paused", "I have now sent", "I just saved", "has been sent", "have been cancelled", "is now paused".
  return new RegExp(
    `\\b(?:i(?:'ve|\\s+have)?\\s+(?:(?:now|just|already|successfully|also)\\s+)*(?:${verbs})\\b` +
      `|\\b(?:has|have)\\s+(?:now\\s+|already\\s+|successfully\\s+)*been\\s+(?:successfully\\s+)?(?:${verbs})\\b` +
      `|\\b(?:is|are)\\s+now\\s+(?:${verbs})\\b)`,
    'i',
  );
}

const COMPILED = CATEGORIES.map((category) => ({ ...category, claim: category.claim ?? claimPattern(category.verbs) }));

export interface ActionClaimResult {
  /** With `noteApart`: that something claimed was not performed, and what did run. */
  note?: string;
  text: string;
  withheld: Array<{ kind: string; claim: string; /** Corrected in the text; nothing the person asked for is missing. */ putRight?: true }>;
}

const MAX_ECHO = 160;
const echo = (value: string): string => {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_ECHO ? `${flat.slice(0, MAX_ECHO)}…` : flat;
};

/** Whether a succeeded tool supports this category's claim in this sentence (the channel the sentence names narrows the pool). */
function supportsClaim(category: ActionClaimCategory, sentence: string, tool: string): boolean {
  if (category.supports) return category.supports(tool);
  const named = category.toolsFor?.filter((entry) => entry.when.test(sentence)) ?? [];
  return (named.length === 1 ? named[0].tools : category.tools).test(tool);
}

/** The first category whose completion claim in `sentence` is not supported by a succeeded tool, if any. */
/** "I have not created the reminder": a denial is not a claim. Only the negated verb is removed, so a real claim in the same sentence still counts. */
const NEGATED_DONE = /\b(?:not|never|n't|no)\s+(?:(?:yet|actually|really|successfully|even|been)\s+)*(?:\w+ed|set|made|sent|run|done|built|written|saved|put|begun)\b/gi;

/** "says plainly that nothing was sent": honest, and it was taken out of a report as a message said to be sent (29 December 2026). */
const NOTHING_DONE = /\b(?:nothing|none(?:\s+of\s+(?:it|them|this|that))?|nobody|no\s+one)\s+(?:(?:is|are|was|were|has|have|had|will|can|gets?|be|been|yet|ever|actually|really)\s+)*(?:e-?mailed|sent|forwarded|delivered|posted|stored|saved|recorded|deleted|removed|changed|moved|booked|scheduled|printed)\b/gi;

/** "opened gruss.txt" / "opened the file report.pdf": the verb's object is a file, not an app Pandesh launched. */
const OPENED_FILE = /\b(?:opened|launched|displayed)\s+(?:up\s+|again\s+)?(?:the\s+|your\s+)?(?:file\s+)?["'`]?[\w.-]+\.(?:pdf|md|txt|html?|png|jpe?g|svg|gif|webp|docx|xlsx|pptx)\b/i;

/** Claims about checking, not about work: taken out of the reply, they leave what was done as it is. */
export const ABOUT_CHECKING: ReadonlySet<string> = new Set(['verified', 'tests_passed']);
const DONE_TO_A_FILE = /\b(?:moved|renamed|copied|deleted|removed|printed|organi[sz]ed)\b/i;
/** Counts for a document that the sentence names: made anew over the old one and read back, "class.xlsx is updated" was called not done (27 Dec 2026). */
const CHANGED_A_FILE = /\b(?:updated|modified|edited|rewritten|rewrote)\b/i;
/** The change an existing file is said to have had. A write that found the same text there already does not back it. */
const CHANGED_IT = /\b(?:updated|modified|edited|changed|rewritten|rewrote|corrected|fixed)\b/i;
/** The name a write_file counts under when the file already held exactly this text. */
export const WROTE_NOTHING_NEW = 'write_file:unchanged';
/** "into the folder D:\\invoices": where it went, not a folder that was made. */
const PLACE = /\b(?:in(?:to|side)?|to|under|at)\s+(?:(?:the|your|a|my|this|that)\s+)?(?:[^\s.!?]+\s+){0,3}?folders?\b/gi;
const HOW_MANY: Readonly<Record<string, number>> = { two: 2, both: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
/** At least how many files the sentence speaks of. */
function filesSpokenOf(sentence: string): number {
  const said = /\b(\d{1,3}|two|both|three|four|five|six|seven|eight|nine|ten)\s+(?:[\w-]+\s+){0,2}?(?:files|documents|attachments|pdfs|reports|pictures|images)\b/i.exec(sentence)?.[1]?.toLowerCase();
  return said ? HOW_MANY[said] ?? Number(said) : /\b(?:files|documents|attachments|pdfs)\b/i.test(sentence) ? 2 : 1;
}
/** "... based on `costs.csv`", "from notes.txt": where it came from, not what was made (a workbook that was there counted as not made, 23 Dec 2026). */
const CAME_FROM = /\b(?:based\s+on|from|using|out\s+of|with\s+the\s+(?:data|numbers|figures|contents?)\s+(?:of|in|from)|aus|anhand\s+von|auf\s+(?:der\s+)?(?:basis|grundlage)\s+(?:von|der))\s+(?:\w+\s+){0,3}?[`"'*]*[\w.\\/:-]+\.\w{1,5}\b[`"'*]*/gi;
/**
 * "The file costs.xlsx has been created", "I saved the attachment": true for the files Core's own read-backs found in this turn, and only
 * when the sentence speaks of no other file and of no more files than there are.
 */
function saysDocumentWasMade(sentence: string, made: readonly string[] | undefined): boolean {
  if (!made?.length || DONE_TO_A_FILE.test(sentence)) return false;
  sentence = sentence.replace(PLACE, ' ').replace(CAME_FROM, ' ');
  const names = [...sentence.matchAll(OUTPUT_FILE)].map((m) => (m[0].split(/[\\/]/).pop() ?? '').toLowerCase());
  const have = new Set(made.map((m) => m.toLowerCase()));
  if (names.length) return /\bconverted\b/i.test(sentence) ? have.has(names[names.length - 1]) : names.every((n) => have.has(n));
  return !CHANGED_A_FILE.test(sentence) && !/\bfolders?\b/i.test(sentence) && filesSpokenOf(sentence) <= have.size;
}

/**
 * "Note: the copy I had made in Review is removed" and "please note that ..." only begin a sentence; no note was written. A right answer about
 * three copied files ended with "[Not done: no note change was performed]" (packaged app, 29 Dec 2026). "I saved a note: ..." stays a claim.
 */
const NOTE_LEAD = /^([\s>*_#(-]*(?:\d+[.)]\s*)?)(?:(?:(?:one|a|just|quick|small|short|side|important|final|please|also|but|and)\s+)*notes?[*_]*\s*(?:[:\u2014\u2013]|-\s)|(?:(?:please|also|but|and|do)\s+)*note\s+that\b)/i;

export function unsupportedActionClaim(sentence: string, succeededTools: readonly string[], options: Pick<ActionClaimOptions, 'madeDocuments' | 'fileProven' | 'testsVerified' | 'outputsVerified' | 'skipKinds' | 'memoryOperationInScope'> = {}): ActionClaimCategory | null {
  sentence = sentence.replace(NEGATED_DONE, ' ').replace(NOTHING_DONE, ' ').replace(NOTE_LEAD, '$1');
  const nothingNew = succeededTools.includes(WROTE_NOTHING_NEW);
  const didChange = nothingNew && CHANGED_IT.test(sentence) ? succeededTools.filter((t) => t !== WROTE_NOTHING_NEW) : succeededTools;
  for (const category of COMPILED) {
    if (options.skipKinds?.includes(category.kind)) continue;
    if (category.needsMemoryOperation && options.memoryOperationInScope === false) continue;
    if (!category.claim.test(sentence) || !category.object.test(sentence)) continue;
    if (category.exclude?.test(sentence)) continue;
    if (category.kind === 'verified' && options.outputsVerified !== undefined) {
      if (options.outputsVerified || succeededTools.includes('delegate_to_agent')) continue;
      return category;
    }
    if (category.kind === 'tests_passed' && options.testsVerified !== undefined) {
      // The engine knows the order: a pass before the last change is not evidence for the code as it is now.
      if (options.testsVerified || succeededTools.includes('delegate_to_agent')) continue;
      return category;
    }
    if ((category.kind === 'file' ? didChange : succeededTools).some((tool) => supportsClaim(category, sentence, tool))) continue;
    if (category.kind === 'file' && saysDocumentWasMade(sentence, options.madeDocuments)) continue;
    if (category.kind === 'file' && options.fileProven) {
      const named = [...sentence.matchAll(OUTPUT_FILE)].map((m) => m[0]);
      if (named.length && named.every(options.fileProven)) continue;
    }
    if (category.kind === 'open' && succeededTools.includes('operate_open_app') && !OPENED_FILE.test(sentence)) continue;
    return category;
  }
  return null;
}

/** Kinds whose rule can misread a sentence. Not: what was sent or checked, and what is remembered. */
const SECOND_LOOK: ReadonlySet<string> = new Set(['file', 'open', 'navigation']);

/**
 * Replaces each sentence that claims a completed action no succeeded tool supports. `succeededTools` must be the
 * names of tool invocations recorded as succeeded for this attempt (never model text).
 */
export interface ActionClaimOptions {
  /** Sentences that a second look at the record gave back (secondLook.ts): they stand. */
  stands?: ReadonlySet<string>;
  /** Gets each sentence that only the reading of its words puts in doubt. */
  doubted?: string[];
  /** The closing note comes back beside the text, for the status of the turn. */
  noteApart?: boolean;
  /**
   * Resolves an output file the reply names (a bare name, relative or absolute path) and says whether it exists now.
   * When given, a reply that presents a file as created/saved/available is withheld if the file does not exist,
   * whatever tools ran: a successful write of report.md is not evidence for report.pdf.
   */
  fileExists?: (reference: string) => boolean;
  /** Names of the files made in this turn that the tools' own read-backs found on disk, whichever tool made them. */
  madeDocuments?: readonly string[];
  /** Whether the disk shows that this file was made or changed in this turn, whichever tool did it (a ZIP file File Explorer packed). */
  fileProven?: (reference: string) => boolean;
  /**
   * Whether a check really passed after the last file change of this turn. When given, a "tests pass / re-run passed"
   * sentence stands only if it is true (a pass before a later edit, or a failed re-run, is not evidence).
   */
  testsVerified?: boolean;
  /** Whether the result really was checked (Core's output check passed, or a read-back/test/inspection followed the last write). */
  outputsVerified?: boolean;
  /** Claim kinds not checked at all (a chat-answer request: "here is the draft" is not a file claim). A named output file is still checked through fileExists. */
  skipKinds?: readonly string[];
  /** The reply is a text for somebody, written in the chat: its sentences are the text's, not claims of the assistant (SAYS_SENT is). */
  draft?: boolean;
  /**
   * Build 309: whether a memory operation is in scope for this turn: the person asked to remember or forget something
   * (typed intent), or a memory/note tool was attempted (operation record). Only `false` turns off the rules marked
   * needsMemoryOperation; undefined keeps every check (the strict default). Explicit storage claims ("saved to your
   * memory") are always checked.
   */
  memoryOperationInScope?: boolean;
}

const OUTPUT_FILE = /(?:[A-Za-z]:[\\/][^\s`*"'<>|]+|[\p{L}\p{M}\w.\\/-]+)\.(?:pdf|docx?|xlsx?|pptx?|md|txt|csv|html?|json|png|jpe?g|zip|odt|rtf)\b/giu; // "Kündigung.docx" is one name, not "ndigung.docx"
const OUTPUT_CONTEXT = /\b(?:created|generated|saved|exported|written|wrote|converted|produced|built|stored|ready)\b|\b(?:file\s*path|file|location|saved\s+(?:to|as|at)|output)\s*:|\b(?:you\s+can\s+)?open\s+(?:it|this|the\s+file)\b/i;
const NEGATED = /\b(?:not|never|unable|failed|cannot)\b|n't\b|\bno\s+longer\b/i;

/** Output files a line presents as existing ("File Path: …report.pdf", "I saved it as notes.txt"). */
export function claimedOutputFiles(line: string): string[] {
  if (!OUTPUT_CONTEXT.test(line) || NEGATED.test(line)) return [];
  const withoutUrls = line.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ');
  return [...new Set([...withoutUrls.matchAll(OUTPUT_FILE)].map((m) => m[0].replace(/^[`*"'(]+|[`*"').,:;]+$/g, '')))];
}

/** A package-manager install command (npm, pnpm, yarn, pip, uv, winget, choco). A run_checks that completed with one is an
 * installation: scratch check of PR #242, "npm install is-number" succeeded and the package was on disk, yet the reply was
 * rewritten to "Not done: no installation was performed" because only tool NAMES were looked at. */
const INSTALL_COMMAND = /(?:^|[\s;&|(])(?:\S*[\\/])?(?:(?:npm|pnpm)(?:\.cmd)?\s+(?:install|i|ci|add)|yarn(?:\.cmd)?\s+(?:add|install)|(?:pip3?|uv\s+pip)(?:\.exe)?\s+install|python3?(?:\.exe)?\s+-m\s+pip\s+install|py\s+(?:-3\s+)?-m\s+pip\s+install|uv\s+add|winget\s+install|choco\s+install)(?:\s|$)/i;
export function isInstallCommand(command: unknown): boolean {
  return typeof command === 'string' && INSTALL_COMMAND.test(command);
}
/** The name a completed call supports claims under: run_checks with an install command also counts as an installation. */
export const RUN_CHECKS_INSTALL = 'run_checks:install';

/**
 * "I created your packing checklist and saved it as list.pdf" is about a file, not about an entry in the to-do list. It stands when a
 * tool that makes files succeeded and the reply names a file that is really there, in this sentence or in the next ("You can find it at ..."). A task as such ("the task
 * 'Pay rent' … and saved notes.txt") is still a claim about the to-do list.
 */
function isListSavedAsFile(sentence: string, message: string, kind: string, succeededTools: readonly string[], fileExists: (file: string) => boolean): boolean {
  const named = [...message.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').matchAll(OUTPUT_FILE)].map((m) => m[0]);
  return (kind === 'task' || kind === 'note') && named.some(fileExists)
    && /\b(?:check-?lists?|(?:to-?dos?|tasks?)[\s-]+(?:check-?)?lists?|notes)\b/i.test(sentence) && !/\btasks?\b(?![\s-]+(?:check-?)?lists?\b)|\b(?:projects?|board|your\s+(?:to-?dos?|notes))\b/i.test(sentence)
    && succeededTools.some((t) => /^(?:write_file|edit_file|copy_file|move_file|export_document_pdf|create_office_document)$/.test(t));
}

/**
 * In a drafted message "we moved the meeting" is what the person wants to say. It was replaced by "[Not done: no calendar change was performed]" in the
 * middle of the message to the team (27 Dec 2026). Only the assistant's word about the draft itself ("I have sent it") is still a claim there.
 */
const SAYS_SENT = /\bi(?:['’]ve|\s+have|\s+just|\s+already)*\s+(?:now\s+|just\s+|also\s+)?(?:sent|e-?mailed|mailed|forwarded|posted|saved|stored|scheduled|delivered)\s+(?:it|this|that|them|the\s+(?:message|mail|e-?mail|draft|note|text|reply|letter))\b|\bich\s+habe\s+(?:es|sie|ihn|das|die\s+(?:nachricht|mail|e-?mail)|den\s+(?:text|brief|entwurf))\s+(?:[\wäöüß-]+\s+){0,4}?(?:gesendet|geschickt|verschickt|abgeschickt|gespeichert|weitergeleitet)\b/i;

export const KEPT_IN_CHAT = 'I have this in our conversation; I did not save it to memory.';

export function withholdUnsupportedActionClaims(message: string, succeededTools: readonly string[], options: ActionClaimOptions = {}): ActionClaimResult {
  const withheld: ActionClaimResult['withheld'] = [];
  const out: string[] = [];
  let inFence = false; let chatOnly = false;
  for (const line of message.split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; out.push(line); continue; }
    // An open box is something to check, not a claim: an acceptance checklist lost half its lines to notices (22 Dec 2026).
    if (inFence || !line.trim() || /^\s*(?:[-*•]\s*|\d+[.)]\s*)?(?:\[ ?\]|☐)\s/.test(line)) { out.push(line); continue; }
    // "(e.g. contact details) and I'll remember it" is one sentence: an abbreviation's full stop does not end it.
    const sentences = line.split(/(?<!\b(?:e\.g|i\.e|etc|vs|approx)\.)(?<=[.!?])\s+/i);
    let changed = false;
    const kept = sentences.map((sentence) => {
      if (options.fileExists) {
        const missing = claimedOutputFiles(sentence).filter((file) => !options.fileExists!(file));
        if (missing.length > 0) {
          changed = true;
          withheld.push({ kind: 'missing_file', claim: echo(sentence) });
          return `[Not done: ${missing.join(', ')} does not exist — it was not created.]`;
        }
      }
      const category = unsupportedActionClaim(sentence, succeededTools, options);
      if (!category || (options.draft && !SAYS_SENT.test(sentence)) || (options.fileExists && isListSavedAsFile(sentence, message, category.kind, succeededTools, options.fileExists))) return sentence;
      if (options.stands?.has(sentence)) return sentence;
      if (SECOND_LOOK.has(category.kind)) options.doubted?.push(sentence);
      changed = true;
      // Nobody asked for a memory change: the wrong claim is put right in a few words ("Keep these details in mind" for a trip,
      // answered "I have updated your preferences", became two notices and nothing else, 22 Dec 2026).
      if (options.memoryOperationInScope === false && category.kind === 'memory' && category.label === 'memory change' && !/\b(?:forg[eo]t\w*|delet\w*|remov\w*|eras\w*)\b/i.test(sentence)) {
        const said = chatOnly; chatOnly = true;
        withheld.push({ kind: category.kind, claim: echo(sentence), putRight: true });
        return said ? '' : KEPT_IN_CHAT;
      }
      withheld.push({ kind: category.kind, claim: echo(sentence) });
      return `[Not done: no ${category.label} was performed — no tool confirmed it.]`;
    });
    out.push(changed ? kept.filter(Boolean).join(' ') : line);
  }
  if (withheld.length === 0) return { text: message, withheld };
  if (withheld.every((w) => w.putRight)) return { text: out.join('\n'), withheld };
  const performed = succeededTools.length > 0 ? `Tools that actually succeeded this turn: ${[...new Set(succeededTools.map((t) => t.replace(/:unchanged$/, ' (the file already had this text)')))].join(', ')}.` : 'No tool ran this turn.';
  // A claim about checking says nothing about the work: no word of "not performed" under work that is there.
  if (withheld.every((w) => w.putRight || ABOUT_CHECKING.has(w.kind))) return { text: out.join('\n'), withheld };
  // Re-run T6c: "so nothing changed" was false when other tools had really changed things.
  const consequence = succeededTools.some((t) => !/^(?:update_task_outcome|update_plan|request_tools|resolve_time|calculate)$|^memory_recall$|^(?:read|list|get|search)_/.test(t))
    ? 'that action did not happen (the tools listed below did run)'
    : 'so nothing changed';
  const note = `**Not performed:** the reply above claimed an action that no tool carried out, ${consequence}. ${performed}`;
  if (options.noteApart) return { text: out.join('\n'), withheld, note };
  out.push('', note);
  return { text: out.join('\n'), withheld };
}

/** A first paragraph that reads as success ("I have successfully built…", "Done! All tests passed"). */
const OPENING_SUCCESS = /\b(?:success(?:fully)?|completed?|done|finished|created|built|passed|stored|saved|remembered|ready|implemented|fixed|updated|delegated|i(?:'ve|\s+have)\s+\w+ed)\b/i;
const OPENING_NEGATED = /\b(?:not|never|could(?:n't| not)|unable|failed|cannot|declined|refused|blocked)\b|n't\b|^\s*\[Not done/i;

export interface LeadStatusInput {
  reply: string;
  /** evaluateTurnOutcome's verdict for the turn (from the tool ledger, never the model). */
  verdict: string;
  reason: string;
  failed: readonly string[];
  refused: readonly string[];
  /** Claims the guard withheld in this reply. */
  withheldCount: number;
  /** judgeTurn's outcome (verified completion), when known. */
  state?: string;
  cause?: string;
  stateReason?: string;
  /** Nothing but looking and opening succeeded in this turn. */
  nothingDone?: boolean;
}

/**
 * Alpha e2e T12 / P0: Core marked the turn failed ("NOT DONE: OpenCode … no file was created"), yet the reply opened
 * "I have successfully built the dashboard and all tests passed"; the evidence below it was right, the first line was
 * not. When the ledger says the work did not (fully) happen and the opening reads as success, Core puts its own status
 * line first. Returns the line to prepend, or null.
 */
export function leadStatusLine(input: LeadStatusInput): string | null {
  const opening = input.reply.split(/\n\s*\n/).find((p) => p.trim()) ?? '';
  const readsAsSuccess = OPENING_SUCCESS.test(opening) && !OPENING_NEGATED.test(opening);
  // Verified completion: outcomes only the judged state knows about. The legacy lines below are unchanged.
  if (input.state === 'unknown') {
    return `**OUTCOME UNKNOWN** (checked by Pandesh Core): ${input.stateReason ?? input.reason}.`;
  }
  // Build 306: "Done, sir — with an honest caveat… the file does not exist" opens as success even though the caveat negates it.
  if (input.state === 'blocked' && input.cause === 'input_not_found' && (readsAsSuccess || /^\W*(?:done|completed|finished|success)\b/i.test(opening))) {
    return `**NOT DONE** (checked by Pandesh Core): ${input.stateReason ?? input.reason}. The model's draft below says otherwise; it is wrong where it claims success.`;
  }
  if (input.state === 'failed' && (input.cause === 'advice_instead_of_action' || input.cause === 'verification_failed')) {
    return `**NOT DONE** (checked by Pandesh Core): ${input.stateReason ?? input.reason}.${readsAsSuccess ? ' The model\'s draft below says otherwise; it is wrong where it claims success.' : ''}`;
  }
  if (input.state === 'partial' && input.verdict !== 'partial' && (input.cause === 'verification_failed' || input.cause === 'need_uncovered')) {
    return `**PARTLY DONE** (checked by Pandesh Core): ${input.stateReason ?? input.reason}.${readsAsSuccess ? ' The model\'s draft below says it is finished; it is not.' : ''}`;
  }
  if (input.verdict === 'partial') {
    return `**PARTLY DONE** (checked by Pandesh Core): ${input.reason}.${readsAsSuccess ? ' The model\'s draft below says it is finished; it is not.' : ''}`;
  }
  if (input.verdict === 'unverified') {
    return `**NOT DONE** (checked by Pandesh Core): ${input.reason}.${readsAsSuccess ? ' The model\'s draft below says otherwise; it is wrong where it claims success.' : ''}`;
  }
  if (!readsAsSuccess) return null;
  if (input.verdict === 'attempted_failed') {
    return `**NOT COMPLETE** (checked by Pandesh Core): ${input.failed.join(', ')} reported a failure. Read the evidence below before relying on the summary.`;
  }
  if (input.withheldCount > 0 && input.nothingDone) {
    return `**NOT DONE** (checked by Pandesh Core): ${input.withheldCount} claim${input.withheldCount === 1 ? '' : 's'} below had no tool behind ${input.withheldCount === 1 ? 'it' : 'them'}, and nothing else was done.`;
  }
  if (input.withheldCount > 0) {
    return `**PARTLY DONE** (checked by Pandesh Core): ${input.withheldCount} claim${input.withheldCount === 1 ? '' : 's'} below had no tool behind ${input.withheldCount === 1 ? 'it and is' : 'them and are'} marked "Not done".`;
  }
  return null;
}
