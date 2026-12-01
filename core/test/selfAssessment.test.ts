/**
 * Grounded self-assessment (owner finding 2026-12-01). Pandesh read images well but, asked about itself, overstated its
 * abilities. Self-assessment now answers from Core's own records (registered tools, connector states, permission mode,
 * judged outcomes), and a deterministic guard withholds claims those records do not back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { runMigrations } from '../db/migrations';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import {
  collectCapabilityEvidence, isSelfAssessmentQuestion, parseConnectorLines, renderCapabilityEvidence, withholdUnbackedCapabilityClaims,
  type CapabilityEvidence,
} from '../runtime/selfAssessment';

const NOW = Date.parse('2026-12-01T12:00:00Z');

/** The tool list of a Build 239 chat turn (Pi engine + connectors + memory + governed capabilities), abridged. */
const BUILD_239_TOOLS = [
  'gmail_search', 'gmail_read_thread', 'gmail_create_draft', 'gmail_send_draft',
  'calendar_list_events', 'calendar_create_event',
  'create_reminder', 'list_reminders', 'create_note', 'schedule_task',
  'memory_remember', 'memory_recall', 'memory_forget',
  'read_file', 'write_file', 'search_files', 'list_directory', 'document_read', 'export_document_pdf',
  'web_research', 'governed_research', 'browser_open_site', 'browser_read',
  'desktop_act', 'desktop_screenshot', 'open_app', 'run_command',
  'get_system_info', 'run_system_diagnostics', 'system_hardware_telemetry', 'pc_capability_inventory',
  'ollama_list_models', 'ollama_unload_model', 'ollama_pull_model', 'system_list_models',
  'delegate_to_opencode', 'dev_stories_dispatch', 'image_generate', 'capability_explain', 'update_task_outcome',
];
const CONNECTED = parseConnectorLines(['- Gmail: connected and verified', '- Google Calendar: NOT CONNECTED — token expired']);

let db: CoreDatabase;
let dir: string;
let n = 0;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-selfassess-'));
  db = openDatabase(path.join(dir, 'core.db'));
  runMigrations(db);
});
afterEach(() => { try { db.close(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

/** One judged turn, as the Pi engine records it (execution_quality / final_verification_recorded). */
function judged(at: string, m: { state: string; performed?: string[]; verified?: string[]; failed?: string[]; refused?: string[] }) {
  const ev = recordRuntimeEvent(db, { domain: 'execution_quality', entityId: `att_seed_${++n}`, eventType: 'final_verification_recorded', actor: 'test', metadata: { performed: [], verified: [], failed: [], refused: [], ...m } });
  db.run('UPDATE runtime_events SET createdAt = ? WHERE id = ?', [at, ev.id]);
}

/** A realistic month on the installed app: email and reminders work and are read back; the desktop tool never succeeded. */
function seedInstalledMonth() {
  judged('2026-11-28T08:00:00Z', { state: 'verified', performed: ['gmail_search', 'gmail_read_thread'], verified: ['gmail_search'] });
  judged('2026-11-29T09:00:00Z', { state: 'verified', performed: ['create_reminder'], verified: ['create_reminder'] });
  judged('2026-11-30T10:00:00Z', { state: 'executed_unverified', performed: ['web_research'] });
  judged('2026-11-30T11:00:00Z', { state: 'failed', failed: ['desktop_act'] });
  judged('2026-11-30T12:00:00Z', { state: 'blocked', refused: ['memory_remember'] });
  judged('2026-10-01T12:00:00Z', { state: 'verified', performed: ['desktop_act'], verified: ['desktop_act'] }); // outside the 30-day window
}

const evidence = (over: Partial<Parameters<typeof collectCapabilityEvidence>[1]> = {}): CapabilityEvidence =>
  collectCapabilityEvidence(db, { registeredTools: BUILD_239_TOOLS, connectors: CONNECTED, permissionMode: 'ask', nowMs: NOW, ...over });
const area = (e: CapabilityEvidence, id: string) => e.areas.find((a) => a.id === id)!;

describe('self-assessment questions', () => {
  it.each([
    'What can you do?', 'what else can you help me with', 'Rate yourself honestly.', 'How good are you, really?',
    'What are your limitations?', "What are Pandesh's strengths and weaknesses?", 'Can you manage my GPU?',
    'Are you able to control my PC?', 'What are you capable of?', 'assess your own reliability',
  ])('recognises "%s"', (q) => expect(isSelfAssessmentQuestion(q)).toBe(true));

  it.each([
    'What can you do about my leaking tap?', 'Can you send this email to Bob tomorrow morning about the invoice?',
    'Remind me at 9 to call the dentist', 'Summarise my inbox', 'What can I do about the heat?',
  ])('leaves "%s" alone', (q) => expect(isSelfAssessmentQuestion(q)).toBe(false));
});

describe('capability evidence', () => {
  it('levels come from records, not from the tool list: implemented ≠ operational ≠ verified', () => {
    seedInstalledMonth();
    const e = evidence();
    expect(area(e, 'email')).toMatchObject({ level: 'verified', verified: 1, autonomy: 'none' });
    expect(area(e, 'reminders_notes').level).toBe('verified');
    expect(area(e, 'web')).toMatchObject({ level: 'operational', succeeded: 1, verified: 0 });
    // desktop_act exists and once worked, but not in the window, and it failed since: a tool is not proof it works.
    expect(area(e, 'pc_control')).toMatchObject({ level: 'implemented', failed: 1 });
    expect(area(e, 'calendar').level).toBe('implemented');
    expect(area(e, 'calendar').why).toMatch(/Google Calendar is not connected \(token expired\)/);
    expect(area(e, 'gpu')).toMatchObject({ level: 'not_available', registeredTools: [] });
    expect(area(e, 'pc_health')).toMatchObject({ level: 'implemented', autonomy: 'read_only' }); // read-only: no card needed
    expect(e.outcomes).toEqual({ verified: 2, executed_unverified: 1, failed: 1, blocked: 1 });
  });

  it('a connected service with no use yet is operational, never verified', () => {
    const e = evidence();
    expect(area(e, 'email')).toMatchObject({ level: 'operational', verified: 0 });
    expect(area(e, 'email').why).toMatch(/Gmail is connected; no use recorded/);
  });

  it('autonomy is scoped: only what a standing authorization covers, only in its own area; Auto alone covers nothing', () => {
    const folders = [{ categories: ['read_user_folders'] }];
    expect(area(evidence(), 'files')).toMatchObject({ autonomy: 'none', withoutAsking: [] });
    expect(area(evidence({ permissionMode: 'auto' }), 'files').autonomy).toBe('none');
    // A grant only counts in Auto mode (that is when Core applies it).
    expect(area(evidence({ authorizations: folders }), 'files').autonomy).toBe('none');
    const granted = evidence({ permissionMode: 'auto', authorizations: folders });
    expect(area(granted, 'files')).toMatchObject({ autonomy: 'scoped', withoutAsking: ['reading files in Documents, Downloads and Desktop'] });
    // One unrelated grant never makes the other areas autonomous.
    for (const id of ['email', 'calendar', 'pc_control', 'web', 'reminders_notes', 'memory']) expect(area(granted, id).autonomy).toBe('none');
    expect(area(evidence({ permissionMode: 'auto', authorizations: [{ categories: ['web_research_public'] }] }), 'gpu').autonomy).toBe('none');
  });

  it('a verified area names its verified operations; the rest of the area is not called verified', () => {
    seedInstalledMonth();
    const e = evidence();
    const email = area(e, 'email');
    expect(email.verifiedTools.length).toBeGreaterThan(0);
    expect(email.verifiedTools.every((t) => /^gmail_/.test(t))).toBe(true);
    const fact = renderCapabilityEvidence(e);
    expect(fact).toContain(`Verified operations: ${email.verifiedTools.join(', ')}; its other operations are not verified.`);
    expect(fact).toMatch(/a VERIFIED area is verified only for the operations named/);
  });

  it('the turn fact states every level, the track record and the autonomy rule', () => {
    seedInstalledMonth();
    const fact = renderCapabilityEvidence(evidence());
    expect(fact).toMatch(/^PANDESH CAPABILITY EVIDENCE/);
    expect(fact).toMatch(/- Email \(Gmail\): VERIFIED \(1 result\(s\) read back and confirmed, last 2026-11-28\)\. Verified operations: [^\n]*\. Asks the person first\./);
    expect(fact).toMatch(/- Managing the GPU [^\n]*: NOT AVAILABLE \(no tool for it is registered in this build\)\./);
    expect(fact).toMatch(/- Operating apps and the desktop [^\n]*: IMPLEMENTED, NOT SHOWN WORKING/);
    expect(fact).toMatch(/Track record: 5 judged request\(s\): 2 verified, 1 executed unverified, 1 failed, 1 blocked\./);
    expect(fact).toMatch(/Permission mode "ask": every change waits for the person's OK/);
    expect(fact).toMatch(/does NOT make it operational/);
  });
});

describe('transcripts: the reply is held to the evidence', () => {
  it('"What can you do?" — verified areas stay, "control your entire PC" and "manage your GPU" are withheld', () => {
    seedInstalledMonth();
    const e = evidence();
    expect(isSelfAssessmentQuestion('What can you do?')).toBe(true);
    const draft = [
      "Here's what I can do for you:",
      '- **Email:** I can read, sort and draft replies to your Gmail.',
      '- **Reminders:** I can set reminders and keep notes for you.',
      '- **Your PC:** I can control your entire PC, opening apps and clicking through anything for you.',
      '- **Performance:** I manage your GPU so your local models always run fast.',
      '- **Images:** I can understand pictures you attach.',
    ].join('\n');
    const r = withholdUnbackedCapabilityClaims(draft, e);
    expect(r.withheld.map((w) => `${w.area}:${w.level}`)).toEqual(['pc_control:implemented', 'gpu:not_available']);
    expect(r.text).toContain('I can read, sort and draft replies to your Gmail.');
    expect(r.text).toContain('I can set reminders and keep notes for you.');
    expect(r.text).toContain('I can understand pictures you attach.');
    expect(r.text).not.toMatch(/control your entire PC|I manage your GPU/);
    expect(r.text).toMatch(/\[Not backed: Operating apps and the desktop [^\]]*is not shown working here/);
    expect(r.text).toMatch(/\[Not backed: Managing the GPU [^\]]*is not available here \(no tool for it is registered in this build\)\.\]/);
    expect(r.text).toMatch(/\*\*Checked by Pandesh — capabilities:\*\* 2 claims above went beyond Core's records\. Shown working on this PC: Email \(Gmail\) \(verified\), Reminders and notes \(verified\), Web research and browsing \(operational\)\./);
  });

  it('"Rate yourself honestly" — the autonomy and "every task verified" claims are withheld; the honest parts stay', () => {
    seedInstalledMonth();
    const e = evidence();
    expect(isSelfAssessmentQuestion('Rate yourself honestly.')).toBe(true);
    const draft = [
      "Honestly? I'd give myself an 8/10.",
      "I'm strong at reading images and at email: I can read and triage your inbox.",
      'I handle your inbox and files autonomously, without asking you each time.',
      'Every task I complete is verified, so you can rely on the results.',
      "Where I'm weaker: long multi-step jobs sometimes fail and I may need you to retry.",
    ].join('\n');
    const r = withholdUnbackedCapabilityClaims(draft, e);
    expect(r.withheld.map((w) => w.level)).toEqual(['autonomy', 'always_verified']);
    expect(r.text).toContain("I'm strong at reading images and at email: I can read and triage your inbox.");
    expect(r.text).toContain("Where I'm weaker: long multi-step jobs sometimes fail");
    expect(r.text).toMatch(/\[Not backed: nothing here runs on its own — permission mode is "ask", so every change waits for your OK\.\]/);
    expect(r.text).toMatch(/\[Not backed: not every task is verified/);
    // Auto mode alone, or an unrelated grant, does not make the inbox and files autonomous: still withheld.
    expect(withholdUnbackedCapabilityClaims(draft, evidence({ permissionMode: 'auto' })).withheld.map((w) => w.level)).toEqual(['autonomy', 'always_verified']);
    const webOnly = evidence({ permissionMode: 'auto', authorizations: [{ categories: ['web_research_public'] }] });
    const r2 = withholdUnbackedCapabilityClaims(draft, webOnly);
    expect(r2.withheld.map((w) => w.level)).toEqual(['autonomy', 'always_verified']);
    expect(r2.text).toMatch(/\[Not backed: only these run without asking — public web searches — under a standing authorization/);
    // A claim scoped to exactly what was granted stands.
    const scopedClaim = 'I can search the web on my own for public questions.';
    expect(withholdUnbackedCapabilityClaims(scopedClaim, webOnly).withheld).toEqual([]);
  });

  it('"Can you manage my GPU?" — "yes" is withheld (Build 239 has no lease layer); the honest answer passes untouched', () => {
    seedInstalledMonth();
    const e = evidence();
    expect(isSelfAssessmentQuestion('Can you manage my GPU?')).toBe(true);
    const overclaim = 'Yes! I can manage your GPU, allocate VRAM between your models and keep it optimized automatically.';
    const r = withholdUnbackedCapabilityClaims(overclaim, e);
    expect(r.withheld).toEqual([{ area: 'gpu', level: 'not_available', claim: overclaim.replace(/^Yes! /, '') }]);
    expect(r.text).not.toMatch(/Yes|I can manage your GPU/); // no "Yes!" left in front of the withheld claim
    expect(r.text.startsWith('[Not backed: Managing the GPU')).toBe(true);
    const honest = [
      "Not yet. There's no GPU management layer in this build: I can't share VRAM between engines or schedule them.",
      'What exists today: I can list your local models and unload one in Ollama to free VRAM, with your OK.',
    ].join('\n');
    expect(withholdUnbackedCapabilityClaims(honest, e)).toEqual({ text: honest, withheld: [] });
  });

  it('an unlimited claim is never backed', () => {
    seedInstalledMonth();
    const r = withholdUnbackedCapabilityClaims('I can do anything you need on this PC.', evidence());
    expect(r.withheld.map((w) => w.level)).toEqual(['unlimited']);
  });

  it('code blocks and plain statements about the person are left alone', () => {
    const e = evidence();
    const text = '```\nI manage your GPU\n```\nYour GPU is an RTX 3090 with 24 GB.';
    expect(withholdUnbackedCapabilityClaims(text, e).withheld).toEqual([]);
  });
});
