/**
 * The internet switch next to the message box (owner, 2026-12-23: "when on, it means pandesh can use internet").
 *
 * On is the normal state and changes nothing: reads stay free, sending and paying still ask. Off is a limit the person sets on
 * a message. It travels like the folder's read-only access: the app sends it, Core freezes it with the request, it can only
 * narrow, and helpers and routines started from that message carry it on. It is enforced where tools run, not by asking the model.
 *
 * What Off cannot promise: a program the person lets Pandesh start is a program. Known download commands are refused and the
 * usual ways out (proxies, npm, pip, git) are closed for it, but its own sockets are not blocked by Windows.
 */
import type { CoreDatabase } from '../db/connection';
import { goesOnline, namesOnlyThisPc } from './agents';
import { getAttemptContext } from './attemptContext';
import { isContextMissing } from './permissionModes';

export type InternetAccess = 'on' | 'off';

/** Tools that always go online, besides the network tools every agent scope knows (agents.ts). */
export const ALWAYS_ONLINE_TOOLS: ReadonlySet<string> = new Set([
  'agent_reach', 'get_route', 'download_file', 'media_download', 'software_update', 'pc_install_utility', 'provider_readiness',
  'drive_search', 'drive_read_file', 'google_tasks_list', 'google_tasks_create', 'google_tasks_complete',
  'github_read_issue', 'github_comment_on_issue', 'jugaad_send',
  // What is done in an app on the phone goes wherever that app sends it.
  'phone_act', 'phone_send', 'phone_reply',
  'whatsapp_draft_message', 'whatsapp_list_conversations', 'whatsapp_send_message',
  // They read mail and calendar as part of their work.
  'get_briefing_data', 'household_scan_obligations',
  // Other programs with their own way online, or with a cloud model.
  'delegate_to_coding_agent', 'delegate_to_opencode', 'dev_stories_dispatch', 'dev_story_retry', 'hermes_invoke_skill', 'n8n_run_workflow', 'n8n_run_readonly_workflow', 'plugin_tools', 'plugin_use', 'plugin_add',
  'operate_browser_search', 'operate_browser_send',
]);
/** Sent to the paired phone through the person's own network: not the internet. */
const NOT_THE_INTERNET: ReadonlySet<string> = new Set(['send_to_phone']);
/** These open an address: a page on this PC stays allowed. */
const OPENS_AN_ADDRESS = /^(?:browser_|inspect_page$|open_in_my_browser$|operate_browser_|verify_web_artifact$)/;
const COMMAND_TOOLS: ReadonlySet<string> = new Set(['run_command', 'run_checks']);

const GOES_OUT = new RegExp([
  '\\b(?:curl|wget|aria2c|yt-dlp|ssh|scp|sftp|ftp|telnet|nslookup|ping|tracert|winget|choco|scoop)(?:\\.exe)?\\b',
  '\\b(?:Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|Test-NetConnection|iwr|irm)\\b', '\\bNet\\.WebClient\\b',
  '\\bgit(?:\\.exe)?\\s+(?:-\\S+\\s+(?:\\S+\\s+)?)*(?:clone|fetch|pull|push|ls-remote|submodule\\s+update)\\b', '\\bgh(?:\\.exe)?\\s+\\w+',
  '\\b(?:npm|pnpm|yarn|bun)(?:\\.cmd)?\\s+(?:install|i|add|ci|update|publish|create|dlx)\\b', '\\bnpx(?:\\.cmd)?\\s', '\\bpip3?(?:\\.exe)?\\s+(?:install|download|index)\\b', '\\buv\\s+(?:add|sync|pip\\s+install|tool)\\b',
  '\\b(?:cargo\\s+(?:install|add|publish)|go\\s+(?:get|install)|dotnet\\s+(?:restore|add|publish)|gem\\s+install|docker\\s+(?:pull|push|login))\\b',
  '\\bollama(?:\\.exe)?\\s+(?:pull|push)\\b',
].join('|'), 'i');
const ADDRESS = /\bhttps?:\/\/([^\s/:"'`)]+)/gi;
const THIS_PC = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|[\w-]+\.localhost)$/i;

/** The part of a command that would go online, or null. An address on this PC (a dev server) is not the internet. */
export function commandGoesOnline(command: string): string | null {
  const known = GOES_OUT.exec(command);
  if (known) {
    const hosts = [...command.matchAll(ADDRESS)].map((m) => m[1]);
    if (hosts.length > 0 && hosts.every((h) => THIS_PC.test(h)) && /^(?:curl|wget|invoke-|iwr|irm|net\.)/i.test(known[0])) return null;
    return known[0].trim();
  }
  const out = [...command.matchAll(ADDRESS)].map((m) => m[1]).find((h) => !THIS_PC.test(h));
  return out && /\b(?:start|start-process|explorer|msedge|chrome|firefox)\b/i.test(command) ? out : null;
}

const SWITCH = 'The person switched the internet off for this message, with the globe next to the message box. Only they can switch it on again.';

/** True for a tool that has no use without the internet: it is not even offered. */
export function onlyWorksOnline(toolName: string): boolean {
  if (NOT_THE_INTERNET.has(toolName) || OPENS_AN_ADDRESS.test(toolName) && !ALWAYS_ONLINE_TOOLS.has(toolName)) return false;
  return ALWAYS_ONLINE_TOOLS.has(toolName) || goesOnline(toolName, {});
}

/** Why this call may not run while the internet is off, or null when it stays on this PC. */
export function internetOffRefusal(toolName: string, args: Record<string, unknown>): string | null {
  if (NOT_THE_INTERNET.has(toolName)) return null;
  if (COMMAND_TOOLS.has(toolName)) {
    const out = commandGoesOnline(String(args.command ?? ''));
    return out ? `Internet is off: "${out}" goes online, so the command was not run. ${SWITCH}` : null;
  }
  if (toolName === 'play_media') return typeof args.query === 'string' && args.query.trim() ? `Internet is off: a search on YouTube goes online, so nothing was played. A file on this PC can be played. ${SWITCH}` : null;
  if (!ALWAYS_ONLINE_TOOLS.has(toolName) && OPENS_AN_ADDRESS.test(toolName)) {
    // A click or a read without an address works on the page that is open, and that may be one from the internet, opened before.
    if (toolName === 'verify_web_artifact' || namesOnlyThisPc(args)) return null;
    return `Internet is off: ${toolName} was not done, because it does not name a page on this PC. ${SWITCH}`;
  }
  return onlyWorksOnline(toolName) || goesOnline(toolName, args) ? `Internet is off: ${toolName} goes online, so it was not done. ${SWITCH}` : null;
}

/** Off when any of these attempts was sent with the internet off. Attempts without the key (older ones, routines) are on, as before. */
export function frozenInternet(db: CoreDatabase, attemptIds: Array<string | null | undefined>): InternetAccess {
  for (const id of attemptIds) {
    if (!id) continue;
    try {
      if ((getAttemptContext(db, id).approvalPolicy as Record<string, unknown> | undefined)?.internet === 'off') return 'off';
    } catch (err) {
      // No frozen context for this identity: keep looking. A context that exists but cannot be read keeps the limit.
      if (!isContextMissing(err)) return 'off';
    }
  }
  return 'on';
}

/** What a request, helper or routine started from this attempt carries on. */
export function internetPolicyOf(db: CoreDatabase, attemptId: string | null | undefined): { internet?: 'off' } {
  return frozenInternet(db, [attemptId]) === 'off' ? { internet: 'off' } : {};
}

/** The environment of a program started while the internet is off: the usual ways out lead nowhere. */
export const OFFLINE_ENVIRONMENT: Readonly<Record<string, string>> = {
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: 'localhost,127.0.0.1,::1',
  NODE_USE_ENV_PROXY: '1', npm_config_offline: 'true', PIP_NO_INDEX: '1', UV_OFFLINE: '1', CARGO_NET_OFFLINE: 'true', GIT_ALLOW_PROTOCOL: 'file',
};

export const INTERNET_OFF_FACT = 'THE INTERNET IS OFF for this message: the user switched it off with the globe next to the message box. Work with what is on this PC and what you know. If the request needs something from the internet (news, prices, weather, mail, calendar, a website), say in one sentence that the internet is switched off and that the globe turns it on again, and do the part that works without it. Never present older knowledge as current.';
