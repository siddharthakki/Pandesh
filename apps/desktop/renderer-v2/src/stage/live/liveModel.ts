/**
 * Build 264: turning real Pandesh data into Stage data. Pure functions (tested in apps/desktop/test/stageLive.test.ts).
 *
 *  - The brain: knowledge graph (Second Brain) + recent mail and who sent it + open tasks + Pandesh's skills.
 *  - Skills: one star per tool family; a star lights up only when a tool of that family really runs.
 *  - Hands: browser / desktop tools are Pandesh driving something on screen.
 */
import type { StageCard, StageEdge, StageGraph, StageNode, StageNodeKind, StageTask } from '../stageTypes';
import { ageText, columnOf, isStaleWorker } from '../../boardModel';

// ------------------------------------------------------------------ skills (tool families)

export interface SkillFamily { id: string; label: string; summary: string; match: RegExp; hands?: boolean }

/** First match wins. `hands`: the tool drives something on screen (shown as the red "driving" frame). */
export const SKILL_FAMILIES: SkillFamily[] = [
  { id: 'gmail', label: 'Gmail', summary: 'Read, search, draft and send mail', match: /^gmail_|^mail_/ },
  { id: 'calendar', label: 'Calendar', summary: 'Your calendars and events', match: /^calendar_/ },
  { id: 'drive', label: 'Google Drive', summary: 'Read your Drive files', match: /^drive_/ },
  { id: 'gtasks', label: 'Google Tasks', summary: 'List, add and complete tasks', match: /^google_tasks_|^add_task|^list_tasks/ },
  { id: 'browser', label: 'Browser', summary: 'Pages in your browser (Panda Bridge)', match: /^browser_|^inspect_page|^operate_browser_/, hands: true },
  { id: 'desktop', label: 'Windows apps', summary: 'Apps on this PC, through the screen', match: /^desktop_act|^operate_|^open_app/, hands: true },
  { id: 'screen', label: 'Screen', summary: 'Looks at windows and screenshots', match: /^desktop_|^find_installed_app/ },
  { id: 'files', label: 'Files', summary: 'Find, read and change files', match: /^(list_directory|find_files|file_|copy_file|move_file|open_local_file|find_duplicate_files|document_|ocr|read_file|write_file|pdf_|export_document|create_office_document|page_count)/ },
  { id: 'terminal', label: 'Terminal', summary: 'Runs commands and tests', match: /^run_|^shell_|^listening_ports/ },
  { id: 'coders', label: 'Coding workers', summary: 'OpenCode and other coding agents', match: /^delegate_|^dev_stor/ },
  { id: 'image', label: 'Image Studio', summary: 'Local image generation (ComfyUI)', match: /^comfyui_|^image_/ },
  { id: 'workshop', label: 'Studio', summary: '3D scenes, designs, video', match: /^build_scene|^create_(design|simulation|video)|^media_|^workshop_/ },
  { id: 'memory', label: 'Memory', summary: 'What Pandesh knows about you', match: /^memory_|^create_note|^create_commitment|^list_commitments/ },
  { id: 'reminders', label: 'Reminders and bots', summary: 'Reminders, schedules, bots', match: /^create_reminder|^list_reminders|^dismiss_reminder|^bot_|^list_scheduled|^cancel_scheduled/ },
  { id: 'web', label: 'Web research', summary: 'Searches and reads the web (asks first)', match: /^governed_research|^web_|^agent_reach/ },
  { id: 'weather', label: 'Weather', summary: 'Forecasts (asks first)', match: /^get_weather|^weather/ },
  { id: 'missions', label: 'Missions', summary: 'Long jobs with steps', match: /^mission_|^declare_execution_plan|^execution_plan/ },
  { id: 'pc', label: 'This PC', summary: 'System, drives, models, GPU', match: /^get_system_info|^pc_|^list_system|^ollama_|^gpu_|^list_printers|^list_network/ },
  { id: 'navigate', label: 'Pandesh screens', summary: 'Opens places in this app', match: /^navigate_to/ },
];

export function skillNodeId(familyId: string): string { return `skill:${familyId}`; }

export function familyOf(toolName: string | undefined | null): SkillFamily | null {
  if (!toolName) return null;
  const t = toolName.toLowerCase();
  return SKILL_FAMILIES.find((f) => f.match.test(t)) ?? null;
}

/** What Pandesh is driving for a running tool step, or null when the tool does not touch the screen. */
export function handsFor(toolName: string | undefined | null, label: string): string | null {
  const f = familyOf(toolName);
  if (!f?.hands) return null;
  const what = label.trim();
  return what ? `${f.label} · ${what}` : f.label;
}

// ------------------------------------------------------------------ the brain

export interface BrainGraphInput { nodes: Array<{ id: string; type: string; label: string; count?: number }>; edges: Array<{ from: string; to: string }> }
export interface MailInput { id: string; subject: string; fromName: string; fromAddress: string; received: string; folder?: string; snippet?: string }
export interface TaskInput { attemptId: string; title: string; status: string; activity?: string; createdAt?: string }

const BRAIN_KIND: Record<string, StageNodeKind | undefined> = {
  fact: 'note', note: 'note', commitment: 'task', artifact: 'file', document: 'file', entity: 'note', conversation: 'event',
};
const BRAIN_WORD: Record<string, string> = { fact: 'Memory', note: 'Note', commitment: 'Commitment', artifact: 'Made by Pandesh', document: 'Your document', entity: 'Thing', conversation: 'Chat' };

export function shortDate(iso: string | undefined, now = Date.now()): string | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso); if (!Number.isFinite(t)) return undefined;
  const days = Math.floor((now - t) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * The owner's brain for the Stage. Every node is something Pandesh has (no filler). Ids are stable across reloads
 * (`skill:gmail`, `mail:<id>`, `person:<address>`, `task:<attemptId>`, `brain:<graph id>`), so stars keep their place.
 */
/** Build 285: GET /v1/stage/galaxy (core/runtime/stageGalaxy.ts). */
export interface GalaxyInput {
  items: Array<{ id: string; kind: StageNode['kind']; label: string; summary?: string; at?: string; link?: string; weight?: number; group?: string; unread?: boolean }>;
  edges: StageEdge[];
  sources?: Array<{ source: string; ok: boolean; count: number; detail?: string }>;
}

/** Roadmap R7 — sources that could not be read; the Stage shows them as actionable chips outside the collapsed list. */
export type GalaxySource = NonNullable<GalaxyInput['sources']>[number];
export function failedSources(sources: readonly GalaxySource[]): GalaxySource[] { return sources.filter((s) => !s.ok); }
export function sourceChipTitle(s: GalaxySource): string {
  return s.detail ? `${s.source} could not be read (${s.detail}) — click to try again` : `${s.source} could not be read — click to try again`;
}

const GALAXY_KINDS = new Set<StageNode['kind']>(['person', 'mail', 'file', 'event', 'folder', 'app']);

/** Build 285: the legend's counters. Known = every star that is a real thing; found = lit by a request this session. */
export function galaxyCounts(graph: StageGraph, lit: ReadonlySet<string>): { known: number; byKind: Array<{ kind: StageNode['kind']; n: number }>; found: number } {
  const by = new Map<StageNode['kind'], number>();
  for (const n of graph.nodes) if (n.kind !== 'skill' && !n.id.startsWith('ask:')) by.set(n.kind, (by.get(n.kind) ?? 0) + 1);
  const known = [...by.values()].reduce((a, b) => a + b, 0);
  return { known, byKind: [...by.entries()].map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n), found: [...lit].filter((id) => !id.startsWith('ask:') && !id.startsWith('skill:')).length };
}

export function buildLiveGraph(input: { brain?: BrainGraphInput | null; mail?: MailInput[]; tasks?: TaskInput[]; galaxy?: GalaxyInput | null; now?: number }): StageGraph {
  const now = input.now ?? Date.now();
  const nodes = new Map<string, StageNode>();
  const edges: StageEdge[] = [];
  const add = (n: StageNode) => { if (!nodes.has(n.id)) nodes.set(n.id, n); };
  for (const f of SKILL_FAMILIES) add({ id: skillNodeId(f.id), label: f.label, kind: 'skill', weight: 0.9, summary: f.summary, when: 'skill' });

  // Build 285: the real galaxy (Calendar per account, important mail, Drive, folders, projects, apps). The ids match
  // resultGraph's (drive:<id>, thread:<id>, gevent:<id>), so a star a request finds is the same star that lights up.
  for (const it of input.galaxy?.items ?? []) {
    if (!GALAXY_KINDS.has(it.kind) || typeof it.id !== 'string' || typeof it.label !== 'string') continue;
    add({ id: it.id, label: it.label.slice(0, 120), kind: it.kind, weight: typeof it.weight === 'number' ? it.weight : 0.35, summary: it.summary, when: shortDate(it.at, now), ...(it.link ? { link: it.link } : {}), ...(it.unread ? { unread: true, ...(it.at ? { at: it.at } : {}) } : {}) });
    const skill = it.id.startsWith('thread:') ? 'gmail' : it.id.startsWith('gevent:') ? 'calendar' : it.id.startsWith('drive:') ? 'drive' : it.id.startsWith('app:') ? 'desktop' : it.id.startsWith('dir:') && !(input.galaxy?.edges ?? []).some((e) => e.to === it.id) ? 'files' : null; // a root folder hangs off Files
    if (skill) edges.push({ from: skillNodeId(skill), to: it.id });
  }
  for (const e of input.galaxy?.edges ?? []) if (nodes.has(e.from) && nodes.has(e.to)) edges.push({ from: e.from, to: e.to });

  for (const n of input.brain?.nodes ?? []) {
    const kind = BRAIN_KIND[n.type]; if (!kind) continue; // clusters and unknown types are not stars
    add({ id: `brain:${n.id}`, label: n.label || BRAIN_WORD[n.type] || n.type, kind, weight: Math.min(1, 0.3 + (n.count ?? 1) * 0.05), summary: BRAIN_WORD[n.type] });
  }
  for (const e of input.brain?.edges ?? []) {
    const a = `brain:${e.from}`; const b = `brain:${e.to}`;
    if (nodes.has(a) && nodes.has(b)) edges.push({ from: a, to: b });
  }
  if (input.brain?.nodes.length) for (const n of input.brain.nodes) if (nodes.has(`brain:${n.id}`)) { edges.push({ from: skillNodeId('memory'), to: `brain:${n.id}` }); break; }

  const sent = new Map<string, number>();
  for (const m of input.mail ?? []) sent.set(m.fromAddress.toLowerCase(), (sent.get(m.fromAddress.toLowerCase()) ?? 0) + 1);
  for (const m of input.mail ?? []) {
    const mailId = `mail:${m.id}`; const addr = m.fromAddress.toLowerCase(); const personId = `person:${addr}`;
    add({ id: mailId, label: m.subject || '(no subject)', kind: 'mail', weight: 0.35, summary: `From ${m.fromName || m.fromAddress}${m.folder ? ` · ${m.folder}` : ''}`, when: shortDate(m.received, now) });
    add({ id: personId, label: m.fromName || m.fromAddress, kind: 'person', weight: Math.min(1, 0.3 + (sent.get(addr) ?? 1) * 0.12), summary: `${sent.get(addr) ?? 1} recent mail${(sent.get(addr) ?? 1) > 1 ? 's' : ''} · ${m.fromAddress}` });
    edges.push({ from: personId, to: mailId }, { from: skillNodeId('gmail'), to: mailId });
  }
  for (const t of input.tasks ?? []) {
    const id = `task:${t.attemptId}`;
    add({ id, label: t.title || 'Task', kind: 'task', weight: t.status === 'running' ? 0.8 : 0.4, summary: t.activity || t.status, when: shortDate(t.createdAt, now) });
  }
  return { nodes: [...nodes.values()], edges };
}

// ------------------------------------------------------------------ runs → tasks

export interface RunStepLike { id: string; kind: string; label: string; state: string; toolName?: string }

/** The last few tool steps of the current turn as Stage tasks (newest last). */
export function stepsToTasks(steps: RunStepLike[], max = 3): StageTask[] {
  return steps.filter((s) => s.kind === 'tool').slice(-max).map((s) => ({
    id: `step:${s.id}`,
    title: s.label || familyOf(s.toolName)?.label || s.toolName || 'Step',
    state: s.state === 'running' ? 'running' : s.state === 'ok' ? 'done' : 'failed',
    progress: familyOf(s.toolName)?.label,
  }));
}

/**
 * Build 276: a markdown table as plain lines ("Downloads: 12 GB."), its header and the |:---| rule dropped. The owner saw
 * "Folder Name Size :--- :---" in an answer card; voice read the same.
 */
export function tablesAsLines(text: string): string {
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const isRule = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line) || /^\s*\|\s*:?-{3,}:?\s*\|\s*$/.test(line);
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const isRow = /^\s*\|.*\|\s*$/.test(lines[i]);
    if (isRow && i + 1 < lines.length && isRule(lines[i + 1])) { i++; continue; } // header + rule: the rows say it
    if (isRule(lines[i])) continue;
    if (isRow) {
      const c = cells(lines[i]).filter(Boolean);
      out.push(c.length > 1 ? `${c[0]}: ${c.slice(1).join(', ')}.` : `${c[0] ?? ''}`);
      continue;
    }
    out.push(lines[i]);
  }
  return out.join('\n');
}

/** Text for speaking and captions: no code blocks, links or markdown marks. */
export function speakable(text: string, max = 1200): string {
  return tablesAsLines(text)
    // Thinking-channel markers some local models leak into their text ("thought <channel|>", "<|channel|>").
    .replace(/\bthought\s*<\|?channel\|?>?/gi, ' ')
    .replace(/<\|?\/?(channel|message|start|end|think|thought)\|?>?/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' (code block) ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[─-╿]+/g, ' ') // tree and box lines (├──, └──)
    .replace(/[*_`#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const FILLERS = new Set(['yeah', 'yes', 'yep', 'ok', 'okay', 'thanks', 'thank you', 'hmm', 'mm', 'uh', 'um', 'right', 'cool', 'nice', 'great', 'no', 'nope', 'bye']);
/** Only an acknowledgement ("Yeah.", "Thank you!"): never sent when heard in the automatic follow-up window. */
export function isFiller(text: string): boolean { return FILLERS.has(text.toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim()); }

// ------------------------------------------------------------------ Build 267: "needs you" as Stage cards

export interface NeedsTaskInput { attemptId: string; title?: string | null; status: string; live: boolean; interrupted: boolean; conversationId?: string | null; createdAt?: string | null; cancellable?: boolean; cancelRequestedAt?: string | null }
export interface NeedsWorkerInput { storyId: string; title: string; agent: string; state: 'failed' | 'awaiting_review'; reason: string; since: string; conversationId: string | null; canRetry: boolean }

/** Build 276: a worker agent (OpenCode, Claude Code…) waiting for the owner's Allow, as Core lists it. */
export interface NeedsApprovalInput { requestId: string; agentLabel: string; line: string; task: string; expiresAt: string; confidential: boolean }

/** How many "needs you" cards the Stage shows at once; the rest are one "+N more" card that opens Work. */
export const NEEDS_ON_STAGE = 3;

/**
 * Everything waiting on the owner, as Stage decision cards (newest first), the same items Work counts as "needs you".
 * Honest buttons only: an approval can be decided where its real details are, so a waiting task gets "Review" (opens its
 * conversation on the Stage, where Core's own approval card appears with Allow / No); a worker gets "Review in chat" or,
 * when Core allows it, "Retry". The approval already shown for the open conversation is not repeated.
 */
export function needsCards(input: { tasks: NeedsTaskInput[]; workers: NeedsWorkerInput[]; now: number; decisionShown?: boolean; shownAttemptId?: string | null; /** Build 271: cards the owner closed (they stay waiting in Work). */ dismissed?: ReadonlySet<string>; /** Build 276 */ approvals?: NeedsApprovalInput[] }): StageCard[] {
  const { now } = input;
  const items: Array<{ at: number; card: StageCard }> = [];
  // Build 276: agent approvals first (they expire). Allow / Don't allow right here; a confidential one only opens Work, where the full card
  // asks for the extra confirmation.
  for (const a of input.approvals ?? []) {
    items.push({ at: Number.MAX_SAFE_INTEGER, card: {
      id: `needs:approval:${a.requestId}`, kind: 'decision',
      meta: `Needs you · ${a.agentLabel} waits for your OK · expires ${new Date(a.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      title: `Allow ${a.agentLabel}: ${a.task}`, body: a.line,
      actions: a.confidential ? [{ id: 'work', label: 'Review in Work', primary: true }] : [{ id: 'allow', label: `Allow ${a.agentLabel}`, primary: true }, { id: 'refuse', label: "Don't allow" }, { id: 'work', label: 'Details' }],
    } });
  }
  const waiting = input.tasks.filter((t) => columnOf(t) === 'needs');
  for (const t of waiting) {
    // Core holds one pending approval at a time (not per chat) and the Stage already shows it with Allow / No: that task is not repeated.
    if (input.decisionShown && (t.attemptId === input.shownAttemptId || waiting.length === 1)) continue;
    items.push({ at: Date.parse(String(t.createdAt ?? '')) || 0, card: {
      id: `needs:task:${t.attemptId}`, kind: 'decision', meta: `Needs you · waiting for your OK${t.createdAt ? ` · ${ageText(t.createdAt, now)}` : ''}`,
      title: t.title || 'A task is waiting for you',
      actions: [
        ...(t.conversationId ? [{ id: 'review', label: 'Review', primary: true }] : [{ id: 'work', label: 'Open in Work' }]),
        // Build 271: only when Core says the task can still be stopped, and not twice.
        ...(t.cancellable && !t.cancelRequestedAt ? [{ id: 'cancel', label: 'Cancel task' }] : []),
      ],
    } });
  }
  for (const w of input.workers) {
    if (isStaleWorker(w, now)) continue; // stopped over a day / waiting over a week: Work's collapsed "Older" group, not "needs you"
    const actions = [
      ...(w.state === 'failed' && w.canRetry ? [{ id: 'retry', label: 'Retry', primary: true }] : []),
      ...(w.conversationId ? [{ id: 'chat', label: w.state === 'failed' ? 'Open chat' : 'Review in chat', primary: w.state !== 'failed' }] : []),
      // Build 276: the owner is done with a stopped task: it leaves Needs you everywhere (the card's × only hides it here).
      ...(w.state === 'failed' ? [{ id: 'close', label: 'Close task' }] : []),
    ];
    items.push({ at: Date.parse(w.since) || 0, card: {
      id: `needs:worker:${w.storyId}`, kind: 'decision',
      meta: `Needs you · ${w.state === 'failed' ? 'stopped' : 'waiting for your review'} · ${w.agent}${w.since ? ` · ${ageText(w.since, now)}` : ''}`,
      title: w.title || 'Worker task', body: w.reason ? w.reason.split(/(?<=[.!?])\s/)[0].slice(0, 160) : undefined,
      actions: actions.length ? actions : [{ id: 'work', label: 'Open in Work' }],
    } });
  }
  items.sort((a, b) => b.at - a.at);
  if (input.dismissed?.size) for (let i = items.length - 1; i >= 0; i--) if (input.dismissed.has(items[i].card.id)) items.splice(i, 1);
  const shown = items.slice(0, NEEDS_ON_STAGE).map((i) => i.card);
  const more = items.length - shown.length;
  if (more > 0) shown.push({ id: 'needs:more', kind: 'decision', meta: 'Needs you', title: `+${more} more waiting`, actions: [{ id: 'work', label: 'Open Work' }] });
  return shown;
}

// ------------------------------------------------------------------ Build 268: real tool results as Stage cards

export interface ToolActivityInput {
  id: string; state: string; title?: string | null; capability?: string | null; detail?: string | null;
  preview?: { kind?: string; title?: string; url?: string; path?: string; artifactIds?: string[]; excerpt?: string; diff?: string; command?: string; exitCode?: number | null; tests?: { passed?: number; failed?: number; total?: number; line?: string }; items?: Array<{ title: string; meta?: string; ref?: { kind: 'drive' | 'mail' | 'event'; id: string; link?: string } }> } | null;
}

/** Families whose results are worth a card. Bookkeeping tools (memory, navigation, reminders, plans) light their star only. */
const CARD_FAMILIES = new Set(['gmail', 'calendar', 'drive', 'gtasks', 'browser', 'desktop', 'screen', 'files', 'terminal', 'coders', 'image', 'workshop', 'web', 'weather']);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

/**
 * One finished tool step → the card it earns on the Stage, from the preview the host saved for it (masked by `mask`). Nothing is
 * invented: no preview content, no card. Failed steps get no card (the task list already says so). The card flies out of
 * the tool's own skill star. `artifactIds` (pictures, screenshots) are loaded by the caller into `imageUrl`.
 */
export function toolCard(a: ToolActivityInput, toolName: string | undefined, mask: (s: string) => string = (s) => s, at?: string): (StageCard & { artifactId?: string }) | null {
  if (a.state !== 'completed') return null;
  const fam = familyOf(toolName ?? a.capability ?? undefined);
  const p = a.preview ?? null;
  const ids = p?.artifactIds ?? [];
  if (!fam || (!CARD_FAMILIES.has(fam.id) && !ids.length)) return null;
  const title = clip(mask(p?.title || a.title || fam.label), 90);
  const meta = `${fam.label}${at ? ` · ${at}` : ''}`;
  const base = { id: `tool:${a.id}`, sourceNodeId: skillNodeId(fam.id), meta, title };
  // A picture (made or seen): the picture itself.
  if (ids.length) return { ...base, kind: 'image', body: a.detail ? clip(mask(a.detail), 140) : undefined, artifactId: ids[0], actions: [{ id: 'open', label: 'Open' }] };
  // Code: the change as a diff, and what the tests said.
  if (p?.diff) {
    const tests = p.tests ? `${(p.tests.failed ?? 0) > 0 ? '✗' : '✓'} ${p.tests.line ?? `${p.tests.passed ?? 0} passed, ${p.tests.failed ?? 0} failed`}` : '';
    // The title names the file, so the diff's own header lines (---, +++, @@) are left out.
    const lines = mask(p.diff).split(/\r?\n/).filter((l) => l.trim() && !/^(---|\+\+\+|@@|diff |index )/.test(l));
    return { ...base, kind: 'code', body: [lines.slice(0, tests ? 12 : 14).join('\n'), tests].filter(Boolean).join('\n') };
  }
  // A command: what ran, the end of its output, and how it ended.
  if (p?.command) {
    const ok = p.exitCode === 0 && !((p.tests?.failed ?? 0) > 0);
    const end = p.tests?.line ? `${ok ? '✓' : '✗'} ${p.tests.line}` : p.exitCode === null || p.exitCode === undefined ? '' : `${ok ? '✓' : '✗'} exit ${p.exitCode}`;
    const out = p.excerpt ? mask(p.excerpt).split(/\r?\n/).filter((l) => l.trim()).slice(-6).join('\n') : '';
    return { ...base, kind: 'code', title: clip(`$ ${mask(p.command)}`, 90), body: [out, end].filter(Boolean).join('\n') || undefined };
  }
  // A web page: where it is, and what it said (untrusted text, shortened).
  if (p?.url && (fam.id === 'web' || fam.id === 'browser')) {
    return { ...base, kind: 'web', meta: `${fam.label} · ${hostOf(p.url) || 'page'}`, body: p.excerpt ? clip(mask(p.excerpt).replace(/\s+/g, ' '), 220) : undefined, actions: [{ id: 'open', label: 'Open page' }] };
  }
  const excerpt = p?.excerpt ? clip(mask(p.excerpt).replace(/\s+/g, ' '), 220) : a.detail ? clip(mask(a.detail), 200) : '';
  const listed = Boolean(p?.items?.length);
  if (fam.id === 'gmail') return excerpt || listed ? { ...base, kind: 'mail', body: excerpt || undefined } : null;
  if (fam.id === 'calendar') return excerpt || listed ? { ...base, kind: 'calendar', body: excerpt || undefined } : null;
  if (fam.hands) return { ...base, kind: 'app', body: excerpt || undefined };
  if (p?.path) return { ...base, kind: 'file', body: [mask(p.path), excerpt].filter(Boolean).join('\n') };
  return excerpt ? { ...base, kind: 'text', body: excerpt } : null;
}

/**
 * Build 284, the live relationship graph (slice 1): what a request really touched, as linked stars. The request is a node, linked to
 * the skill of each tool it ran, and each skill to the real things that tool returned (Drive files, mail threads, events) by the
 * ids in the tool's own output. Nothing without a `ref` becomes a node, and no link is guessed.
 */
export interface ResultRef { nodeId: string; kind: 'drive' | 'mail' | 'event'; title: string; meta?: string; link?: string }
export interface ResultGraph { nodes: StageNode[]; edges: StageEdge[]; lit: string[]; refs: ResultRef[] }
const REF_NODE_KIND: Record<ResultRef['kind'], StageNodeKind> = { drive: 'file', mail: 'mail', event: 'event' };
const REF_PREFIX: Record<ResultRef['kind'], string> = { drive: 'drive', mail: 'thread', event: 'gevent' };
export function askNodeId(attemptId: string): string { return `ask:${attemptId}`; }
export function resultGraph(attemptId: string, request: string, steps: Array<{ toolName?: string; activity: ToolActivityInput }>, mask: (s: string) => string = (s) => s): ResultGraph {
  const ask = askNodeId(attemptId);
  const nodes = new Map<string, StageNode>(); const edges: StageEdge[] = []; const refs: ResultRef[] = []; const lit: string[] = [];
  const edge = (from: string, to: string) => { if (!edges.some((e) => e.from === from && e.to === to)) edges.push({ from, to }); };
  for (const { toolName, activity } of steps) {
    if (activity.state !== 'completed') continue;
    const fam = familyOf(toolName ?? activity.capability ?? undefined);
    const items = (activity.preview?.items ?? []).filter((it) => it.ref);
    if (!fam || !items.length) continue;
    if (!nodes.has(ask)) nodes.set(ask, { id: ask, label: clip(mask(request.trim() || 'Your request'), 60), kind: 'task', weight: 0.85, summary: 'You asked', when: 'now' });
    const skill = skillNodeId(fam.id);
    edge(ask, skill);
    for (const it of items) {
      const r = it.ref!;
      const id = `${REF_PREFIX[r.kind]}:${r.id}`;
      if (!nodes.has(id)) {
        nodes.set(id, { id, label: clip(mask(it.title), 60), kind: REF_NODE_KIND[r.kind], weight: 0.5, summary: it.meta ? clip(mask(it.meta), 90) : fam.label });
        refs.push({ nodeId: id, kind: r.kind, title: mask(it.title), ...(it.meta ? { meta: mask(it.meta) } : {}), ...(r.link ? { link: r.link } : {}) });
      }
      edge(skill, id);
      if (!lit.includes(id)) lit.push(id);
    }
  }
  if (nodes.has(ask)) lit.unshift(ask);
  return { nodes: [...nodes.values()], edges, lit, refs };
}
/** The brain plus what requests touched: new stars are added, existing ones (same id) keep their place. */
export function mergeGraph(base: StageGraph, extra: { nodes: StageNode[]; edges: StageEdge[] }): StageGraph {
  if (!extra.nodes.length && !extra.edges.length) return base;
  const ids = new Set(base.nodes.map((n) => n.id));
  const nodes = [...base.nodes, ...extra.nodes.filter((n) => !ids.has(n.id))];
  const have = new Set(nodes.map((n) => n.id)); const seen = new Set(base.edges.map((e) => `${e.from}>${e.to}`));
  const edges = [...base.edges, ...extra.edges.filter((e) => have.has(e.from) && have.has(e.to) && !seen.has(`${e.from}>${e.to}`))];
  return { nodes, edges };
}

/** Build 271: how many listed things (mails, events) of one step get a card of their own, next to its summary card. */
export const ITEM_CARDS = 2;

/**
 * Build 271: the first few things a Gmail or Calendar step listed (the important mails of an inbox check, the next events),
 * each as its own card flying out of the same star. Only what the tool returned (subject and sender, event and time).
 */
export function toolItemCards(a: ToolActivityInput, toolName: string | undefined, mask: (s: string) => string = (s) => s): StageCard[] {
  if (a.state !== 'completed') return [];
  const fam = familyOf(toolName ?? a.capability ?? undefined);
  if (!fam || (fam.id !== 'gmail' && fam.id !== 'calendar' && fam.id !== 'drive')) return [];
  // Build 285: a card flies out of its own item's star (the same id the galaxy and resultGraph use), else the skill's.
  return (a.preview?.items ?? []).slice(0, ITEM_CARDS).map((it, i) => ({
    id: `tool:${a.id}:${i}`, kind: fam.id === 'gmail' ? 'mail' as const : fam.id === 'drive' ? 'file' as const : 'calendar' as const,
    sourceNodeId: it.ref && REF_PREFIX[it.ref.kind] ? `${REF_PREFIX[it.ref.kind]}:${it.ref.id}` : skillNodeId(fam.id),
    meta: clip(mask([fam.label, it.meta].filter(Boolean).join(' · ')), 90), title: clip(mask(it.title), 90),
  }));
}

// ------------------------------------------------------------------ Build 269: speaking while writing, and voice commands

/**
 * The finished sentences of a streaming answer not spoken yet: from `spokenUpTo` (a position in `speakable(text)`) to the end
 * of the last complete sentence. Text after an unclosed code fence waits, so code is never read out half-written.
 */
export function newSentences(text: string, spokenUpTo: number): { chunk: string; upTo: number } {
  const fences = text.split('```').length - 1;
  const safe = fences % 2 === 1 ? text.slice(0, text.lastIndexOf('```')) : text;
  const s = speakable(safe, 4000);
  let end = -1;
  // Only a stop followed by more text ends a sentence: at the very end it may still be "3." of "3.14" (the rest comes at the end of the answer).
  // Before an unclosed code fence the text is final, so its last sentence counts too.
  for (const m of s.matchAll(fences % 2 === 1 ? /[.!?…](?=\s|$)/g : /[.!?…](?=\s)/g)) end = m.index! + 1;
  if (end <= spokenUpTo) return { chunk: '', upTo: spokenUpTo };
  return { chunk: s.slice(spokenUpTo, end).trim(), upTo: end };
}

/** B-06: "stop everything" halts all work and every timed loop until the owner resumes. Plain "stop" keeps its meaning. */
const STOP_ALL_WORDS = /^(stop everything( now)?|stop all|stop all of it|stop all tasks|emergency stop|halt everything|stop everything please|please stop everything)$/;
const STOP_WORDS = /^(stop|stop it|stop that|stop talking|stop the task|cancel( it| that| the task)?|be quiet|quiet|enough|never ?mind|abort)$/;
const YES_WORDS = /^(yes|yeah|yep|yes please|yes allow( it)?|allow( it)?|approve( it)?|go ahead|do it|ok(ay)? do it|confirm(ed)?|sure)$/;
const NO_WORDS = /^(no|nope|no thanks|deny( it)?|don'?t|do not|reject( it)?|don'?t do it|not now|cancel( it| that)?)$/;

/**
 * A short spoken command instead of a request. "stop" stops speech and the running task. With a decision on the Stage, "yes"
 * / "allow it" approves it and "no" / "deny" declines it; anything longer than six words is never a command.
 */
export function voiceCommand(text: string, decisionShown: boolean): 'stop' | 'stop_all' | 'approve' | 'deny' | null {
  const t = text.toLowerCase().replace(/^(hey |ok )?(pandesh|jarvis)[,!. ]*/, '').replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > 6) return null;
  if (STOP_ALL_WORDS.test(t)) return 'stop_all';
  if (decisionShown && YES_WORDS.test(t)) return 'approve';
  if (decisionShown && NO_WORDS.test(t)) return 'deny';
  if (STOP_WORDS.test(t)) return 'stop';
  return null;
}
// ------------------------------------------------------------------ Build 270: the conversation so far, and tasks in orbit

/**
 * Build 279: does this reply need the answer panel? Yes when the caption could not show it whole: longer than a caption
 * (captionOf's 180 characters), or with structure (a list, a table, several lines). A short plain reply stays a caption.
 */
/**
 * Build 330 (scene 04): what the answer panel holds when a turn ends. A turn typed in the Chat panel never goes through the
 * Stage's own send, so nothing cleared the panel: the previous turn's long answer ("NOT DONE ...") stayed on screen beside
 * a newer "Done". The newest reply replaces it: it opens in the panel when it needs one, and otherwise the panel closes.
 */
export function answerAfterTurn(attemptId: string, text: string): { id: string; text: string } | null {
  return needsAnswerPanel(text) ? { id: attemptId, text } : null;
}

export function needsAnswerPanel(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return t.length > 180 || /(^|\n)\s*(?:[-*]|\d+[.)])\s+\S/.test(t) || /(^|\n)\s*\|.*\|\s*(\n|$)/.test(t) || t.split('\n').filter((l) => l.trim()).length > 2;
}

/**
 * Build 280: the conversation's latest real reply after the last user message: Core's own notes ("gemma4:12b did not finish this
 * … Continuing with …") are not a reply.
 */
export function latestReply(messages: Array<{ id: string; role: string; content: string }>): { id: string; text: string } | null {
  const lastUser = messages.map((m) => m.role).lastIndexOf('user');
  const after = messages.slice(lastUser + 1).filter((m) => m.role === 'assistant' && m.content.trim() && !/^\*\*[^*]+ did not finish this:\*\*/.test(m.content.trim()));
  const last = after[after.length - 1];
  return last ? { id: last.id, text: last.content } : null;
}

/**
 * Earlier messages for the faint history above the captions: the last `max` user/assistant messages, oldest first, as plain
 * speakable text. When the captions already show the latest exchange (`latestShown`), that exchange is not repeated.
 */
export function historyItems(messages: Array<{ id: string; role: string; content: string }>, latestShown: boolean, max = 8): Array<{ id: string; who: 'you' | 'pandesh'; text: string }> {
  let list = messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim());
  if (latestShown) {
    const lastUser = list.map((m) => m.role).lastIndexOf('user');
    if (lastUser >= 0) list = list.slice(0, lastUser);
  }
  return list.slice(-max).map((m) => ({ id: m.id, who: (m.role === 'user' ? 'you' : 'pandesh') as 'you' | 'pandesh', text: speakable(m.content, 240) })).filter((m) => m.text);
}

/** Running tasks as satellites: only what Core says is live (a dead worker's attempt never orbits), with how long it has run. */
export function satellitesOf(tasks: Array<{ attemptId: string; title?: string | null; status: string; live: boolean; interrupted: boolean; elapsedMs?: number }>): Array<{ id: string; label: string; sub?: string }> {
  return tasks
    .filter((t) => (t.status === 'running' || t.status === 'validating') && t.live && !t.interrupted)
    .slice(0, 6)
    .map((t) => {
      const m = Math.floor((t.elapsedMs ?? 0) / 60000);
      return { id: t.attemptId, label: t.title || 'Task', sub: m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : m >= 1 ? `${m} min` : 'now' };
    });
}
// ------------------------------------------------------------------ Build 286: the running matrix and the trackers

export interface AutomationInput { id: string; title: string; purpose?: string | null; enabled: boolean; nextRunAt: string | null; lastRunAt: string | null; lastResult?: { status: string; reason?: string | null; at?: string | null } | null }
export interface MissionInput { id: string; objective: string; status: string; steps?: Array<{ status: string }>; liveActivity?: { tool: string } | null; createdAt?: string; updatedAt?: string }
export interface WorkerItemInput { id: string; executor: string | null; state: string; stateLabel?: string; instruction: string; progress?: string | null; createdAt: string; origin?: { title: string | null } }
export type MatrixState = 'running' | 'waiting' | 'scheduled' | 'paused' | 'failed' | 'done';
export interface MatrixRow { id: string; source: 'routine' | 'mission' | 'worker'; label: string; state: MatrixState; detail: string; at?: string; nodeId: string; /** What Core is told when the person closes the row; absent while it runs or is only planned. */ closeId?: string }

const WORKER_NAME: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes' };
const ORDER: Record<MatrixState, number> = { running: 0, waiting: 1, failed: 2, scheduled: 3, paused: 4, done: 5 };
const hhmm = (iso: string | null | undefined) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''; };

/**
 * Everything Pandesh does on its own, in one list: scheduled routines (next run, last result), background missions (step
 * n of m, what it is using) and worker agents (Claude Code, OpenCode…). Only what Core reports; finished things stay for a
 * day so the owner sees what completed. Running first, then waiting for the owner, failed, next due.
 */
export function runningMatrix(input: { automations?: AutomationInput[]; missions?: MissionInput[]; workers?: WorkerItemInput[]; now?: number; max?: number; /** Closed by the person (Core's list). */ away?: readonly string[] }): MatrixRow[] {
  const now = input.now ?? Date.now();
  const recent = (iso?: string | null) => { const t = iso ? Date.parse(iso) : NaN; return Number.isFinite(t) && now - t < 86_400_000; };
  const rows: MatrixRow[] = [];
  const away = new Set(input.away ?? []);
  for (const a of input.automations ?? []) {
    // One failed run: closed or a day old, the job is simply planned again.
    const closeId = `run:${a.id}:${a.lastRunAt ?? ''}`;
    const failed = Boolean(a.lastResult && /fail|error/i.test(a.lastResult.status) && recent(a.lastRunAt) && !away.has(closeId));
    const state: MatrixState = !a.enabled ? 'paused' : failed ? 'failed' : 'scheduled';
    const detail = [a.enabled && a.nextRunAt ? `next ${shortDate(a.nextRunAt, now) === 'today' ? hhmm(a.nextRunAt) : `${shortDate(a.nextRunAt, now)} ${hhmm(a.nextRunAt)}`}` : 'paused',
      a.lastRunAt ? `last ${hhmm(a.lastRunAt)}${a.lastResult ? ` ${failed ? 'failed' : a.lastResult.status}` : ''}` : ''].filter(Boolean).join(' · ');
    rows.push({ id: `routine:${a.id}`, source: 'routine', label: a.title, state, detail, at: a.lastRunAt ?? undefined, nodeId: `routine:${a.id}`, ...(state === 'failed' ? { closeId } : {}) });
  }
  for (const m of input.missions ?? []) {
    // An interrupted one is over too after a day (2026-12-25: one from November still stood here).
    if (m.status !== 'running' && (away.has(m.id) || !recent(m.updatedAt ?? m.createdAt))) continue;
    const steps = m.steps ?? [];
    const finished = steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length;
    const state: MatrixState = m.status === 'running' ? 'running' : m.status === 'failed' || m.status === 'interrupted' ? 'failed' : 'done';
    const detail = [steps.length ? `step ${Math.min(steps.length, finished + (state === 'running' ? 1 : 0))} of ${steps.length}` : '', m.liveActivity ? `using ${m.liveActivity.tool}` : '', state === 'done' ? m.status.replace(/_/g, ' ') : ''].filter(Boolean).join(' · ');
    rows.push({ id: `mission:${m.id}`, source: 'mission', label: clip(m.objective, 70), state, detail, at: m.updatedAt ?? m.createdAt, nodeId: `mission:${m.id}`, ...(state === 'running' ? {} : { closeId: m.id }) });
  }
  for (const w of input.workers ?? []) {
    const done = ['completed', 'failed', 'cancelled'].includes(w.state);
    if (done && (away.has(w.id) || !recent(w.createdAt))) continue;
    const state: MatrixState = w.state === 'completed' ? 'done' : w.state === 'failed' || w.state === 'cancelled' ? 'failed' : w.state === 'awaiting_approval' || w.state === 'needs_attention' ? 'waiting' : 'running';
    rows.push({ id: `worker:${w.id}`, source: 'worker', label: clip(w.origin?.title || w.instruction, 70), state, detail: [WORKER_NAME[w.executor ?? ''] ?? w.executor ?? 'Worker', w.progress || w.stateLabel || w.state].filter(Boolean).join(' · '), at: w.createdAt, nodeId: `worker:${w.id}`, ...(done ? { closeId: w.id } : {}) });
  }
  return rows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (b.at ?? '').localeCompare(a.at ?? '')).slice(0, input.max ?? 12);
}

/** The rows worth a line under "Running": what runs, waits or just ended. Planned jobs are one line of their own (plannedLine). */
export function activeRows(rows: MatrixRow[]): MatrixRow[] { return rows.filter((r) => r.state !== 'scheduled' && r.state !== 'paused'); }

/** "11 planned · next 00:00 Deal check"; null when nothing is planned. */
export function plannedLine(automations: readonly AutomationInput[], now = Date.now()): { text: string; nextId: string } | null {
  const on = automations.filter((a) => a.enabled && a.nextRunAt && Date.parse(a.nextRunAt) > now).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!));
  if (!on.length) return null;
  const at = shortDate(on[0]!.nextRunAt!, now);
  return { nextId: on[0]!.id, text: `${on.length} planned · next ${at === 'today' ? '' : `${at} `}${hhmm(on[0]!.nextRunAt)} ${clip(on[0]!.title, 40)}` };
}

/** The matrix rows as stars (kind task), so a card can fly out of the routine or mission that produced it. */
export function matrixNodes(rows: MatrixRow[]): StageNode[] {
  return rows.map((r) => ({ id: r.nodeId, label: r.label, kind: 'task' as const, weight: r.state === 'running' ? 0.85 : 0.45, summary: r.detail, when: r.source === 'routine' ? 'routine' : r.source }));
}

/** A row that just finished (or failed) since the last look: one card each, out of its star. Nothing on the first look. */
export function finishedSince(before: MatrixRow[] | null, now: MatrixRow[]): StageCard[] {
  if (!before) return [];
  const prev = new Map(before.map((r) => [r.id, r]));
  const out: StageCard[] = [];
  for (const r of now) {
    const p = prev.get(r.id);
    if (!p) continue;
    const ranAgain = r.source === 'routine' && r.at && r.at !== p.at;
    const ended = (r.state === 'done' || r.state === 'failed') && p.state !== r.state;
    if (!ranAgain && !ended) continue;
    out.push({ id: `done:${r.id}:${r.at ?? r.state}`, kind: 'task', sourceNodeId: r.nodeId, meta: `${r.source === 'routine' ? 'Routine' : r.source === 'mission' ? 'Mission' : 'Worker'} · ${r.state === 'failed' ? 'failed' : 'finished'}`, title: r.label, body: r.detail });
  }
  return out;
}

export interface RevenueTrackInput { id: string; name: string; summary: { qualifiedLeads: number; offersPrepared: number; draftsAwaitingApproval: number; approvedOutreach: number; [k: string]: number } }

/**
 * Standing tracker cards, always from real data: important mail per account (the galaxy's mail stars), the deals
 * pipeline (Core's revenue tracks), and the Room (messages today, how many name you). A tracker with no data is left out.
 */
export function trackerCards(input: { graph: StageGraph; revenue?: RevenueTrackInput[]; room?: { today: number; forYou: number; newest?: string } | null }): StageCard[] {
  const cards: StageCard[] = [];
  // Only what still waits: unread, and not older than two weeks. "13 important mails" were read ones and a test invitation (25 Dec 2026).
  const mail = input.graph.nodes.filter((n) => n.kind === 'mail' && n.id.startsWith('thread:') && n.unread === true && !(n.at && Date.now() - Date.parse(n.at) > 14 * 86_400_000));
  if (mail.length) {
    const per = new Map<string, number>();
    for (const m of mail) { const acct = (m.summary ?? '').split(' · ').pop() || 'Mail'; per.set(acct, (per.get(acct) ?? 0) + 1); }
    cards.push({ id: 'tracker:mail', kind: 'mail', meta: 'Email tracker · important, unread', title: `${mail.length} important mail${mail.length > 1 ? 's' : ''} to read`, body: [...per.entries()].map(([a, n]) => `${a}: ${n}`).join(' · ') + `\nNewest: ${mail[0]!.label}`, sourceNodeId: 'skill:gmail' });
  }
  const tracks = (input.revenue ?? []).filter((t) => t.summary && t.summary.qualifiedLeads + t.summary.offersPrepared + t.summary.draftsAwaitingApproval + t.summary.approvedOutreach > 0);
  if (tracks.length) {
    cards.push({ id: 'tracker:deals', kind: 'decision', meta: 'Deals tracker', title: ((leads: number, drafts: number) => `${leads} qualified lead${leads === 1 ? '' : 's'} · ${drafts} draft${drafts === 1 ? ' waits' : 's wait'} for you`)(tracks.reduce((a, t) => a + t.summary.qualifiedLeads, 0), tracks.reduce((a, t) => a + t.summary.draftsAwaitingApproval, 0)),
      body: tracks.map((t) => `${t.name}: ${t.summary.qualifiedLeads} leads, ${t.summary.offersPrepared} offers, ${t.summary.approvedOutreach} sent`).join('\n') });
  }
  if (input.room && input.room.today) {
    cards.push({ id: 'tracker:room', kind: 'text', meta: 'Messages tracker · Room today', title: `${input.room.today} message${input.room.today > 1 ? 's' : ''}${input.room.forYou ? ` · ${input.room.forYou} for you` : ''}`, ...(input.room.newest ? { body: `Newest: ${input.room.newest}` } : {}) });
  }
  return cards;
}
// ------------------------------------------------------------------ Build 326: how the Stage ends a turn

/** Only a completed turn may fall back to the conversation's last reply; a failed or stopped one must not speak the previous answer. */
export function mayUseLastReply(streamed: string, outcome: string): boolean {
  return !streamed.trim() && outcome === 'completed';
}

/** What the Stage says at the end of a turn: the (speakable) text, else the plain word for the outcome. */
export function finishLine(text: string, outcome: string): string {
  return speakable(text) || (outcome === 'completed' ? 'Done.' : outcome === 'cancelled' ? 'Stopped.' : 'That did not work.');
}
// ------------------------------------------------------------------ Room #395: a card or a roster row opens what it is about

/** Where a click on a Stage card or a "Running" row goes. `focus` is the item's `data-focus-key` on that page. */
export type StageTarget =
  | { kind: 'chat'; conversationId: string }
  | { kind: 'work'; tab: 'active' | 'completed' | 'scheduled' | 'room'; focus?: string }
  | { kind: 'view'; view: 'mailhub' | 'revenue' };

export interface TargetContext {
  missions?: Array<{ id: string; conversationId?: string | null }>;
  workers?: Array<{ id: string; state: string }>;
  /** The Room message the tracker card is about (the newest for the owner today, else the newest today). */
  roomMessageId?: string | null;
}

/**
 * The item a card id or a matrix row id stands for, from the real ids only. A worker or a routine opens Work on that
 * item; a mission opens its conversation (where its steps are shown); the Room tracker opens the Room at its message.
 * Cards that already carry their own buttons (decisions, approvals) and cards with nothing behind them give null.
 */
export function stageTargetOf(id: string, ctx: TargetContext = {}): StageTarget | null {
  if (id === 'tracker:room') return { kind: 'work', tab: 'room', ...(ctx.roomMessageId ? { focus: `message:${ctx.roomMessageId}` } : {}) };
  if (id === 'tracker:mail') return { kind: 'view', view: 'mailhub' };
  if (id === 'tracker:deals') return { kind: 'view', view: 'revenue' };
  const m = /^(?:done:)?(worker|mission|routine):([^:]+)/.exec(id);
  if (!m) return null;
  const [, source, itemId] = m as unknown as [string, 'worker' | 'mission' | 'routine', string];
  if (source === 'routine') return { kind: 'work', tab: 'scheduled', focus: `routine:${itemId}` };
  if (source === 'mission') {
    const mission = (ctx.missions ?? []).find((x) => x.id === itemId);
    return mission?.conversationId ? { kind: 'chat', conversationId: mission.conversationId } : { kind: 'work', tab: 'active', focus: `mission:${itemId}` };
  }
  const w = (ctx.workers ?? []).find((x) => x.id === itemId);
  const ended = w ? ['completed', 'failed', 'cancelled'].includes(w.state) : id.startsWith('done:');
  return { kind: 'work', tab: ended ? 'completed' : 'active', focus: `worker:${itemId}` };
}

/** The Room message the tracker card points at: the newest one today that names the owner, else the newest today. */
export function roomFocusId(today: Array<{ id: string; author: { kind: string }; mentions?: string[] }>): string | null {
  const forYou = today.filter((m) => m.author.kind !== 'owner' && (m.mentions ?? []).includes('owner'));
  return (forYou[forYou.length - 1] ?? today[today.length - 1])?.id ?? null;
}
