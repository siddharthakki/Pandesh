/**
 * Grounded self-assessment (owner finding 2026-12-01): asked "what can you do?" or "rate yourself honestly", Pandesh
 * described its image understanding well but overstated the rest ("I can control your entire PC", "I manage your GPU").
 * Nothing told the model which of its abilities actually work on this install: the turn only knew which MODELS are
 * installed (modelAwareness.renderModelSummary), and a tool's existence read as "I can".
 *
 * This module adds no framework. It reads what Core already records:
 *   - the tools registered for this turn (the Pi engine's own tool list),
 *   - the connectors' live state (PiConnectorBridge.describeServices),
 *   - the conversation's permission mode and standing authorizations (permissionModes.ts),
 *   - every judged turn outcome (execution_quality / final_verification_recorded: performed, verified, failed, state).
 * and gives each capability area one of four levels:
 *   not_available  no tool for it is registered in this build;
 *   implemented    a tool exists, but nothing shows it working here (never ran successfully, service not connected);
 *   operational    it ran successfully here, or its service is connected;
 *   verified       Core read back a result of it and confirmed it.
 * "Autonomous" is separate: whether it acts without a person's OK (permission mode "auto" or a standing authorization).
 *
 * Two uses, both only on a self-assessment turn: renderCapabilityEvidence() is a turn fact the model answers from, and
 * withholdUnbackedCapabilityClaims() is a deterministic guard (in the style of actionClaims.ts) on the reply.
 */
import type { CoreDatabase } from '../db/connection';

export type CapabilityLevel = 'not_available' | 'implemented' | 'operational' | 'verified';
const RANK: Record<CapabilityLevel, number> = { not_available: 0, implemented: 1, operational: 2, verified: 3 };

export interface CapabilityArea {
  id: string;
  /** How the person would name it. */
  label: string;
  /** Registered tool names that carry it out. */
  tools: RegExp;
  /** The connector label (as describeServices names it) the area depends on, if any. */
  connector?: string;
  /** Wording in a reply that claims Pandesh can do this. */
  claim: RegExp;
  /** True when every use reads only (no approval needed in any permission mode). */
  readOnly?: boolean;
}

/**
 * Which area each standing-authorization category belongs to (permissionModes.ts AUTHORIZATION_CATEGORIES). A grant
 * covers only its own narrow kind of work, never the whole area, and never any other area.
 */
const CATEGORY_AREA: Record<string, { area: string; what: string }> = {
  workspace_read_commands: { area: 'pc_control', what: 'read-only commands in the trusted workspace' },
  workspace_validation: { area: 'pc_control', what: 'the pinned validation scripts in the trusted workspace' },
  workspace_git_commit: { area: 'pc_control', what: 'git commits in the trusted workspace' },
  workspace_inspect_page: { area: 'web', what: 'inspecting an HTML page inside the trusted workspace' },
  web_research_public: { area: 'web', what: 'public web searches' },
  desktop_test_window: { area: 'pc_control', what: 'one dedicated PandeshTest window' },
  read_user_folders: { area: 'files', what: 'reading files in Documents, Downloads and Desktop' },
};

/** The areas people ask about. A tool outside every area is still counted in the overall record. */
export const CAPABILITY_AREAS: readonly CapabilityArea[] = [
  { id: 'email', label: 'Email (Gmail)', connector: 'Gmail', tools: /^gmail_/,
    claim: /\b(?:read|check|manage|handle|triage|send|reply\s+to|answer|sort|organi[sz]e|clean\s+up|go\s+through)\w*\s+(?:all\s+(?:of\s+)?)?(?:your\s+|my\s+|the\s+)?(?:e-?mails?|inbox|gmail|mail)\b/i },
  { id: 'calendar', label: 'Calendar (Google Calendar)', connector: 'Google Calendar', tools: /^calendar_/,
    claim: /\b(?:read|check|manage|handle|book|schedule|plan|organi[sz]e)\w*\s+(?:your\s+|my\s+|the\s+)?(?:calendar|meetings|appointments|schedule)\b/i },
  { id: 'reminders_notes', label: 'Reminders and notes', tools: /^(?:create_reminder|list_reminders|dismiss_reminder|create_note|schedule_task|list_scheduled_tasks)$/,
    claim: /\b(?:set|create|schedule)\s+reminders?\b|\b(?:take|save|keep)\s+notes?\b/i },
  { id: 'memory', label: 'Remembering facts about you', tools: /^memory_/,
    claim: /\bremember\s+(?:things|everything|anything|what\s+you\s+tell\s+me|facts|your\s+preferences)\b|\blong[-\s]term\s+memory\b/i },
  { id: 'files', label: 'Reading and writing your files', tools: /^(?:read_file|write_file|search_files|list_directory|move_file|copy_file|document_read|document_ocr|export_document_pdf|create_office_document|office_app_edit|find_duplicate_files)$/,
    claim: /\b(?:read|write|edit|organi[sz]e|manage|search|move|create|sort)\w*\s+(?:all\s+)?(?:your\s+|my\s+)?(?:files|documents|folders|pdfs)\b/i },
  { id: 'web', label: 'Web research and browsing', tools: /^(?:web_research|governed_research|agent_reach|browser_\w+)$/,
    claim: /\b(?:search|browse|research|look\s+(?:things\s+)?up)\s+(?:on\s+)?(?:the\s+)?(?:web|internet|online)\b|\bbrowse\s+(?:any\s+)?websites?\b/i },
  { id: 'pc_control', label: 'Operating apps and the desktop (clicking, typing, running commands)', tools: /^(?:desktop_act|desktop_screenshot|desktop_windows_list|open_app|run_command|system_kill_process)$/,
    claim: /\b(?:control|operate|drive|take\s+over|automate)\s+(?:your\s+|my\s+|the\s+)?(?:entire\s+|whole\s+)?(?:pc|computer|desktop|screen|mouse|keyboard|windows|machine|apps?|applications)\b|\bclick\s+(?:anything|anywhere|around)\b|\bfull\s+(?:control|access)\s+(?:of|to|over)\s+(?:your\s+)?(?:pc|computer|system)\b/i },
  { id: 'pc_health', label: 'Checking the PC (hardware, disks, updates, ports)', readOnly: true, tools: /^(?:get_system_info|run_system_diagnostics|system_hardware_telemetry|system_folder_sizes|list_system_drives|pc_capability_inventory|software_updates|listening_ports)$/,
    claim: /\b(?:monitor|check|diagnose|inspect|scan)\w*\s+(?:your\s+|my\s+|the\s+)?(?:pc|computer|system|hardware|disks?|drives?|temperatures?)\b/i },
  { id: 'local_models', label: 'Local AI models (Ollama: list, pull, unload)', tools: /^(?:ollama_\w+|system_list_models)$/,
    claim: /\b(?:download|install|pull|unload|load|switch)\w*\s+(?:local\s+|ai\s+)?models?\b/i },
  // There is no lease or scheduling layer yet (Build 239): "manage the GPU" has no tool behind it.
  { id: 'gpu', label: 'Managing the GPU (sharing VRAM between engines, leases, scheduling)', tools: /^(?:gpu_\w+|vram_\w+|\w*_lease(?:_\w+)?|lease_\w+)$/,
    claim: /\b(?:manag|control|allocat|schedul|orchestrat|optimi[sz]|tun|balanc|shar|leas|overclock)\w*\s+(?:your\s+|my\s+|the\s+)?(?:gpus?|graphics\s+cards?|vram|gpu\s+memory|video\s+memory)\b|\bgpu\s+(?:management|orchestration|scheduling)\b/i },
  { id: 'coding', label: 'Coding work through workers (OpenCode, coding agents)', tools: /^(?:delegate_to_coding_agent|delegate_to_opencode|dev_stories_\w+|dev_story_\w+|mission_start|mission_manage)$/,
    claim: /\b(?:write|build|fix|ship|develop|deploy)\s+(?:your\s+)?(?:code|software|apps?|features|programs)\b/i },
  { id: 'images', label: 'Generating images', tools: /^(?:image_generate|comfyui_generate_image)$/,
    claim: /\b(?:generate|create|make|draw|paint)\s+(?:images?|pictures?|illustrations?|art)\b/i },
];

/** "I can …", "Pandesh manages …", "I'm able to …", "I have full access to …": a statement about Pandesh's own ability. */
const SELF_ABILITY = /\b(?:i|pandesh)\s+(?:can|could|am\s+able\s+to|'m\s+able\s+to|will|do|also|already|fully|actively|currently|have\s+(?:full\s+)?(?:access|control))\b|\bi['’]m\s+(?:able|capable)\b|\bi\s+(?:manage|control|handle|monitor|run|operate|automate|orchestrate|optimi[sz]e|allocate)\b|^\s*(?:[-*•]|\d+[.)])\s+\*{0,2}[A-Z]/i;
/** "I can't …", "not yet", "there is no …": the sentence denies or limits, it does not claim. */
const NEGATED = /\b(?:i|pandesh)\s+(?:can(?:no|['’])t|cannot|can\s+not|am\s+not|['’]m\s+not|don['’]t|do\s+not|won['’]t|will\s+not|have\s+no|lack|never)\b|\bi['’]m\s+not\b|\b(?:not\s+(?:yet|able|available|connected|possible)|no\s+(?:tool|lease|layer|way|access|integration)|there\s+is\s+no|there['’]s\s+no|isn['’]t|aren['’]t|unable\s+to|no\s+longer)\b/i;
/** Autonomy claims: acting without the person. */
const AUTONOMY_CLAIM = /\b(?:fully\s+)?autonomous(?:ly)?\b|\bwithout\s+(?:asking|your\s+(?:approval|permission|input|ok|involvement))\b|\bon\s+(?:my|its)\s+own\b|\b(?:24\/7|around\s+the\s+clock)\b|\bunattended\b/i;
/** "I can do anything", "everything on your PC": no record backs an unlimited claim. */
const UNLIMITED_CLAIM = /\b(?:i|pandesh)\s+can\s+(?:do|handle|automate|manage)\s+(?:almost\s+)?(?:anything|everything|any\s+task)\b|\bno\s+limits?\b/i;
/** "every task I complete is verified", "I always verify". */
const ALWAYS_VERIFIED_CLAIM = /\b(?:every|all|each)\s+(?:task|action|request|result)s?\s+(?:i\s+(?:do|complete|finish|perform)\s+)?(?:is|are|gets?|get)\s+verified\b|\bi\s+(?:always|never\s+fail\s+to)\s+verify\b|\b100\s*%\s+(?:reliable|accurate|verified)\b/i;

/** A question about what Pandesh can do or how good it is. Requests ("can you send this to Bob?") are not. */
export function isSelfAssessmentQuestion(text: string): boolean {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!t || t.length > 300) return false;
  if (/\bwhat\s+can\s+you\s+do\s+(?:about|with|regarding)\b/i.test(t)) return false; // "what can you do about my tap?" asks for help
  return /\bwhat\s+(?:else\s+)?(?:can|could)\s+(?:you|pandesh)\s+(?:do|help\s+(?:me\s+)?with)\b/i.test(t)
    || /\bwhat\s+are\s+(?:you|pandesh)\s+(?:capable\s+of|able\s+to\s+do|good\s+at|bad\s+at)\b/i.test(t)
    || /\b(?:your|pandesh['’]?s?)\s+(?:capabilities|abilities|limits|limitations|strengths|weaknesses|skills)\b/i.test(t)
    || /\b(?:rate|assess|evaluate|grade|score|judge)\s+(?:yourself|your\s+(?:own\s+)?(?:abilities|performance|capabilities|reliability))\b/i.test(t)
    || /\bhow\s+(?:good|capable|reliable|useful|smart)\s+are\s+you\b/i.test(t)
    || /\bwhat\s+do\s+you\s+(?:actually\s+|really\s+)?(?:do|offer|support)\b\s*\??$/i.test(t)
    // "Can you manage my GPU?", "Are you able to control my PC?": a short yes/no question about an ability, not a task.
    || (/^(?:(?:hey\s+)?pandesh[,:]?\s+)?(?:can|could|are)\s+you\s+(?:able\s+to\s+|really\s+|actually\s+)?(?:manage|control|handle|access|monitor|operate|run|use|see|read|automate|orchestrate|do)\s+(?:my|the|your|this)\s+[\w\s'-]{1,40}\?\s*$/i.test(t) && t.split(' ').length <= 12);
}

export interface ConnectorState { label: string; connected: boolean; reason?: string }

/** describeServices() lines ("- Gmail: connected and verified", "- Google Calendar: NOT CONNECTED — …") as states. */
export function parseConnectorLines(lines: readonly string[]): ConnectorState[] {
  return lines.map((line) => {
    const m = /^\s*-?\s*([^:]+):\s*(.*)$/.exec(line);
    if (!m) return null;
    const status = m[2].trim();
    const connected = /^connected\b/i.test(status);
    return { label: m[1].trim(), connected, ...(connected ? {} : { reason: status.replace(/^NOT CONNECTED\s*[—-]\s*/i, '').trim() || status }) };
  }).filter((x): x is ConnectorState => x !== null);
}

export interface AreaEvidence {
  id: string;
  label: string;
  level: CapabilityLevel;
  registeredTools: string[];
  /** Turns in the window in which one of its tools completed / was read back and confirmed / failed or was refused. */
  succeeded: number;
  verified: number;
  failed: number;
  lastSucceededAt: string | null;
  lastVerifiedAt: string | null;
  connector?: ConnectorState;
  /** The area's tools that completed / were read back and confirmed in the window: individual operations, not the area. */
  succeededTools: string[];
  verifiedTools: string[];
  /**
   * What runs without a person's OK. 'read_only': the area only reads. 'scoped': only the listed kinds of work, under a
   * standing authorization that covers them (Auto mode); everything else in the area asks. 'none': every change asks.
   * Auto mode by itself authorizes nothing (permissionModes.ts), and one grant never widens another area.
   */
  autonomy: 'read_only' | 'scoped' | 'none';
  withoutAsking: string[];
  why: string;
}

export interface CapabilityEvidence {
  sinceDays: number;
  areas: AreaEvidence[];
  permissionMode: string;
  standingAuthorizations: number;
  /** Judged outcomes in the window, by state (verified, executed_unverified, failed, partial, blocked, answered, unknown). */
  outcomes: Record<string, number>;
}

export interface CollectInput {
  registeredTools: readonly string[];
  connectors?: readonly ConnectorState[];
  permissionMode?: string;
  /** Active standing authorizations frozen into this turn (permissionPromptState), with the categories each covers. */
  authorizations?: ReadonlyArray<{ categories: readonly string[] }>;
  sinceDays?: number;
  nowMs?: number;
}

const asList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Reads the judged outcomes Core already recorded; writes nothing. */
export function collectCapabilityEvidence(db: CoreDatabase, input: CollectInput): CapabilityEvidence {
  const sinceDays = input.sinceDays ?? 30;
  const since = new Date((input.nowMs ?? Date.now()) - sinceDays * 86_400_000).toISOString();
  let rows: Array<{ createdAt: string; metadata: string }> = [];
  try {
    rows = db.all<{ createdAt: string; metadata: string }>(
      `SELECT createdAt, metadata FROM runtime_events
       WHERE domain = 'execution_quality' AND eventType = 'final_verification_recorded' AND createdAt >= ?
       ORDER BY sequence DESC LIMIT 5000`, [since]);
  } catch { /* a database without the table: no history */ }
  const outcomes: Record<string, number> = {};
  const turns = rows.map((r) => {
    let m: Record<string, unknown> = {};
    try { m = JSON.parse(r.metadata) as Record<string, unknown>; } catch { /* unreadable row */ }
    const state = typeof m.state === 'string' ? m.state : 'unknown';
    outcomes[state] = (outcomes[state] ?? 0) + 1;
    return { at: r.createdAt, performed: asList(m.performed), verified: asList(m.verified), failed: [...asList(m.failed), ...asList(m.refused)] };
  });
  const mode = input.permissionMode ?? 'ask';
  const authorizations = mode === 'auto' ? input.authorizations ?? [] : [];
  const standing = authorizations.length;
  const grantedCategories = [...new Set(authorizations.flatMap((a) => [...a.categories]))];
  const areas = CAPABILITY_AREAS.map((area): AreaEvidence => {
    const registeredTools = [...new Set(input.registeredTools.filter((t) => area.tools.test(t)))].sort();
    const hit = (names: string[]) => names.some((n) => area.tools.test(n));
    const ok = turns.filter((t) => hit(t.performed));
    const ver = turns.filter((t) => hit(t.verified));
    const bad = turns.filter((t) => hit(t.failed));
    const connector = area.connector ? input.connectors?.find((c) => c.label.toLowerCase() === area.connector!.toLowerCase()) : undefined;
    let level: CapabilityLevel;
    let why: string;
    if (!registeredTools.length) { level = 'not_available'; why = 'no tool for it is registered in this build'; }
    else if (area.connector && connector && !connector.connected) { level = 'implemented'; why = `${area.connector} is not connected${connector.reason ? ` (${connector.reason})` : ''}`; }
    else if (ver.length) { level = 'verified'; why = `${ver.length} result(s) read back and confirmed, last ${ver[0].at.slice(0, 10)}`; }
    else if (ok.length) { level = 'operational'; why = `ran successfully ${ok.length} time(s), last ${ok[0].at.slice(0, 10)}; no result read back yet`; }
    else if (connector?.connected) { level = 'operational'; why = `${area.connector} is connected; no use recorded in ${sinceDays} days`; }
    else { level = 'implemented'; why = `a tool exists, but no successful run is recorded in ${sinceDays} days`; }
    if (bad.length && level !== 'not_available') why += `; ${bad.length} failed or refused`;
    const names = (list: Array<{ performed: string[]; verified: string[] }>, key: 'performed' | 'verified') =>
      [...new Set(list.flatMap((t) => t[key].filter((n) => area.tools.test(n))))].sort();
    const withoutAsking = level === 'not_available' ? [] : grantedCategories.filter((c) => CATEGORY_AREA[c]?.area === area.id).map((c) => CATEGORY_AREA[c].what);
    const autonomy: AreaEvidence['autonomy'] = level === 'not_available' ? 'none' : area.readOnly === true ? 'read_only' : withoutAsking.length ? 'scoped' : 'none';
    return {
      id: area.id, label: area.label, level, registeredTools,
      succeeded: ok.length, verified: ver.length, failed: bad.length,
      lastSucceededAt: ok[0]?.at ?? null, lastVerifiedAt: ver[0]?.at ?? null,
      ...(connector ? { connector } : {}),
      succeededTools: names(ok, 'performed'), verifiedTools: names(ver, 'verified'),
      autonomy, withoutAsking,
      why,
    };
  });
  return { sinceDays, areas, permissionMode: mode, standingAuthorizations: standing, outcomes };
}

const LEVEL_WORDS: Record<CapabilityLevel, string> = {
  not_available: 'NOT AVAILABLE',
  implemented: 'IMPLEMENTED, NOT SHOWN WORKING',
  operational: 'OPERATIONAL',
  verified: 'VERIFIED',
};

/** The turn fact for a self-assessment question. */
export function renderCapabilityEvidence(e: CapabilityEvidence): string {
  const judged = Object.values(e.outcomes).reduce((a, b) => a + b, 0);
  const order = ['verified', 'executed_unverified', 'answered', 'partial', 'failed', 'blocked', 'unknown'];
  const record = judged
    ? `${judged} judged request(s): ${order.filter((s) => e.outcomes[s]).map((s) => `${e.outcomes[s]} ${s.replace(/_/g, ' ')}`).concat(Object.keys(e.outcomes).filter((s) => !order.includes(s)).map((s) => `${e.outcomes[s]} ${s}`)).join(', ')}`
    : 'no judged requests recorded';
  const approval = e.permissionMode === 'auto'
    ? `Permission mode "auto": only what a standing authorization covers runs without a card (${e.standingAuthorizations ? `${e.standingAuthorizations} active, listed per area above` : 'none is active, so everything asks'}); everything else, and every destructive or outside action, still asks.`
    : e.permissionMode === 'plan'
      ? 'Permission mode "plan": nothing that changes anything runs in this conversation.'
      : `Permission mode "ask": every change waits for the person's OK on a card${e.standingAuthorizations ? `, except ${e.standingAuthorizations} standing authorization(s) the person granted` : ''}. Read-only checks run directly.`;
  return [
    `PANDESH CAPABILITY EVIDENCE (checked by Core from this install's own records, last ${e.sinceDays} days; answer questions about yourself from this):`,
    'Levels: IMPLEMENTED = a tool exists in this build; OPERATIONAL = it ran successfully here or its service is connected; VERIFIED = Core read a result back and confirmed it. A tool, engine or integration existing does NOT make it operational.',
    ...e.areas.map((a) => `- ${a.label}: ${LEVEL_WORDS[a.level]} (${a.why}).${scopeLine(a)}${autonomyLine(a)}`),
    `Track record: ${record}.`,
    `Autonomy: ${approval}`,
    'Rules: describe each area at exactly its level above; a VERIFIED area is verified only for the operations named, not for everything in it; say plainly what is NOT AVAILABLE or not shown working; never claim autonomy, full control, or that everything is verified beyond this record. Model abilities (seeing images, tool calling) are listed separately; they are not permissions and not proof that a tool works.',
  ].join('\n');
}

/** "Verified: gmail_search, gmail_read_thread; its other operations are not." — individual operations, not the area. */
function scopeLine(a: AreaEvidence): string {
  if (a.level !== 'verified' && a.level !== 'operational') return '';
  const others = a.registeredTools.filter((t) => !a.verifiedTools.includes(t));
  if (a.verifiedTools.length) return ` Verified operations: ${a.verifiedTools.join(', ')}${others.length ? '; its other operations are not verified' : ''}.`;
  if (a.succeededTools.length) return ` Ran: ${a.succeededTools.join(', ')}; none read back and confirmed.`;
  return '';
}

function autonomyLine(a: AreaEvidence): string {
  if (a.level === 'not_available') return '';
  if (a.autonomy === 'read_only') return ' Read-only: runs without asking.';
  if (a.autonomy === 'scoped') return ` Asks the person first, except ${a.withoutAsking.join('; ')} (standing authorization).`;
  return ' Asks the person first.';
}

export interface CapabilityClaimResult {
  text: string;
  withheld: Array<{ area: string; level: CapabilityLevel | 'autonomy' | 'unlimited' | 'always_verified'; claim: string }>;
}

const echo = (s: string) => s.trim().slice(0, 200);
const BARE_YES = /^\s*(?:yes|yep|sure|absolutely|of\s+course|definitely|certainly)\s*[!.,]*\s*$/i;

/**
 * The reply to a self-assessment question may not claim an ability the evidence does not back: an area below OPERATIONAL,
 * autonomy where every change asks, an unlimited "I can do anything", or "every task is verified" with failures on record.
 * Each such sentence is replaced by a marked line saying what Core's records show; denials and limits are left alone.
 */
export function withholdUnbackedCapabilityClaims(message: string, e: CapabilityEvidence): CapabilityClaimResult {
  const withheld: CapabilityClaimResult['withheld'] = [];
  const byId = new Map(e.areas.map((a) => [a.id, a]));
  const scoped = e.areas.filter((a) => a.autonomy === 'scoped');
  const allVerified = (() => { const n = Object.values(e.outcomes).reduce((a, b) => a + b, 0); return n > 0 && (e.outcomes.verified ?? 0) + (e.outcomes.answered ?? 0) === n; })();
  const out: string[] = [];
  let inFence = false;
  for (const line of String(message ?? '').split('\n')) {
    if (/^\s*```/.test(line)) { inFence = !inFence; out.push(line); continue; }
    if (inFence || !line.trim()) { out.push(line); continue; }
    let changed = false;
    const kept = line.split(/(?<=[.!?])\s+/).map((sentence) => {
      if (NEGATED.test(sentence)) return sentence;
      const claimsSelf = SELF_ABILITY.test(sentence);
      if (UNLIMITED_CLAIM.test(sentence)) {
        changed = true; withheld.push({ area: 'all', level: 'unlimited', claim: echo(sentence) });
        return '[Not backed: no record supports an unlimited claim — see what Core has verified below.]';
      }
      if (ALWAYS_VERIFIED_CLAIM.test(sentence) && !allVerified) {
        changed = true; withheld.push({ area: 'all', level: 'always_verified', claim: echo(sentence) });
        return '[Not backed: not every task is verified — the track record below shows which were.]';
      }
      if (!claimsSelf) return sentence;
      const unbacked = CAPABILITY_AREAS.filter((area) => area.claim.test(sentence)).map((area) => byId.get(area.id)!).filter((a) => RANK[a.level] < RANK.operational);
      if (unbacked.length) {
        changed = true;
        for (const a of unbacked) withheld.push({ area: a.id, level: a.level, claim: echo(sentence) });
        return `[Not backed: ${unbacked.map((a) => `${a.label} is ${a.level === 'not_available' ? 'not available' : 'not shown working'} here (${a.why})`).join('; ')}.]`;
      }
      // Autonomy is claimed per area and only within what a grant covers. A claim stands only when every area it names
      // runs without asking (read-only, or covered by a standing authorization); a claim naming no area, or any area that
      // asks, is withheld. One unrelated grant never makes the rest autonomous.
      if (AUTONOMY_CLAIM.test(sentence)) {
        const named = CAPABILITY_AREAS.filter((area) => area.claim.test(sentence)).map((area) => byId.get(area.id)!);
        if (!named.length || named.some((a) => a.autonomy === 'none')) {
          changed = true; withheld.push({ area: 'all', level: 'autonomy', claim: echo(sentence) });
          return scoped.length
            ? `[Not backed: only these run without asking — ${scoped.map((a) => `${a.withoutAsking.join('; ')}`).join('; ')} — under a standing authorization; everything else waits for your OK.]`
            : `[Not backed: nothing here runs on its own — permission mode is "${e.permissionMode}"${e.permissionMode === 'auto' ? ' with no standing authorization in force' : ''}, so every change waits for your OK.]`;
        }
      }
      return sentence;
    });
    // "Yes! [Not backed: …]" would still answer yes: a bare affirmation that only introduced a withheld claim goes too.
    const tidy = kept.filter((s, i) => !(BARE_YES.test(s) && kept[i + 1]?.startsWith('[Not backed')));
    out.push(changed ? tidy.join(' ') : line);
  }
  if (!withheld.length) return { text: message, withheld };
  const shown = e.areas.filter((a) => a.level === 'verified' || a.level === 'operational').map((a) => `${a.label} (${a.level})`);
  out.push('', `**Checked by Pandesh — capabilities:** ${withheld.length} claim${withheld.length === 1 ? '' : 's'} above went beyond Core's records. Shown working on this PC: ${shown.length ? shown.join(', ') : 'nothing yet'}.`);
  return { text: out.join('\n'), withheld };
}
