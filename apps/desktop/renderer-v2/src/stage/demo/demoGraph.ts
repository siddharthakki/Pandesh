/**
 * Demo data for the Stage: a made-up "brain" (~700 nodes) with a few named nodes the demo story reads.
 * Nothing here is the owner's data. In the app, Core builds the graph from what Pandesh really knows.
 */
import type { StageGraph, StageNode, StageNodeKind } from '../stageTypes';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const DEMO_IDS = {
  landlord: 'person:landlord',
  heatingThread: 'mail:heating-thread',
  heatingReply: 'mail:heating-reply',
  plumberVisit: 'event:plumber-visit',
  invoices: ['file:invoice-electric', 'file:invoice-internet', 'file:invoice-phone'],
  downloads: 'file:downloads',
  invoicesFolder: 'file:invoices-2026',
  fileTask: 'task:file-invoices',
  mailSkill: 'skill:gmail',
  filesSkill: 'skill:files',
  // Coding
  repo: 'file:repo-pandesh', loginRoute: 'file:login-route', loginTest: 'file:login-test', settingsPage: 'file:settings-page',
  vscode: 'skill:vscode', opencode: 'skill:opencode', claudeCode: 'skill:claude-code', gitTask: 'task:fix-login',
  // Images and scenes
  imageStudio: 'skill:image-studio', workshop3d: 'skill:workshop-3d', gardenNote: 'note:garden-party', sofaPhoto: 'file:sofa-photo', livingRoom: 'file:living-room',
  // Windows apps
  excel: 'skill:excel', budget: 'file:budget', winSettings: 'skill:windows-settings', spotify: 'skill:spotify', chrome: 'skill:chrome',
} as const;

const NAMED: StageNode[] = [
  { id: DEMO_IDS.landlord, label: 'R. Verma (landlord)', kind: 'person', weight: 0.8, summary: '14 mails this year · last: heating repair', when: 'today' },
  { id: DEMO_IDS.heatingThread, label: 'Heating repair', kind: 'mail', weight: 0.6, summary: 'You: the heating stopped working, can someone come?', when: '3 days ago' },
  { id: DEMO_IDS.heatingReply, label: 'Re: Heating repair', kind: 'mail', weight: 0.7, summary: 'The plumber can come on Saturday at 10:00.', when: 'today 08:14' },
  { id: DEMO_IDS.plumberVisit, label: 'Plumber visit', kind: 'event', weight: 0.6, summary: 'Saturday 10:00 · at home', when: 'Saturday' },
  { id: DEMO_IDS.invoices[0], label: 'Electricity invoice.pdf', kind: 'file', weight: 0.5, summary: 'Downloads · 212 KB', when: 'Dec 2' },
  { id: DEMO_IDS.invoices[1], label: 'Internet invoice.pdf', kind: 'file', weight: 0.5, summary: 'Downloads · 88 KB', when: 'Dec 1' },
  { id: DEMO_IDS.invoices[2], label: 'Phone invoice.pdf', kind: 'file', weight: 0.5, summary: 'Downloads · 140 KB', when: 'Dec 3' },
  { id: DEMO_IDS.downloads, label: 'Downloads', kind: 'file', weight: 0.9, summary: 'Folder · 1,204 files', when: 'today' },
  { id: DEMO_IDS.invoicesFolder, label: 'Invoices 2026', kind: 'file', weight: 0.8, summary: 'Documents · 11 monthly folders', when: 'Nov 30' },
  { id: DEMO_IDS.fileTask, label: 'File the invoices', kind: 'task', weight: 0.6, summary: 'Every month: Downloads → Invoices 2026', when: 'monthly' },
  { id: DEMO_IDS.mailSkill, label: 'Gmail', kind: 'skill', weight: 1, summary: 'Read, search, draft and send (send asks you)', when: 'connected' },
  { id: DEMO_IDS.filesSkill, label: 'Files', kind: 'skill', weight: 1, summary: 'Find, move and rename files on this PC', when: 'ready' },
  { id: DEMO_IDS.repo, label: 'Pandesh (repo)', kind: 'file', weight: 1, summary: 'Projects folder · branch feat/build-264', when: 'today' },
  { id: DEMO_IDS.loginRoute, label: 'core/api/auth.ts', kind: 'file', weight: 0.6, summary: 'Login route: token check', when: 'last week' },
  { id: DEMO_IDS.loginTest, label: 'auth.test.ts', kind: 'file', weight: 0.5, summary: '12 tests · 1 failing', when: 'today' },
  { id: DEMO_IDS.settingsPage, label: 'Settings.tsx', kind: 'file', weight: 0.6, summary: 'Settings page (no dark mode yet)', when: 'Dec 2' },
  { id: DEMO_IDS.vscode, label: 'VS Code', kind: 'skill', weight: 0.9, summary: 'Open files, edit, run tests', when: 'app' },
  { id: DEMO_IDS.opencode, label: 'OpenCode worker', kind: 'skill', weight: 0.9, summary: 'Coding worker on the local model', when: 'worker' },
  { id: DEMO_IDS.claudeCode, label: 'Claude Code reviewer', kind: 'skill', weight: 0.9, summary: 'Reviews a branch before you merge', when: 'worker' },
  { id: DEMO_IDS.gitTask, label: 'Fix the login test', kind: 'task', weight: 0.6, summary: 'Failing since this morning', when: 'today' },
  { id: DEMO_IDS.imageStudio, label: 'Image Studio', kind: 'skill', weight: 0.9, summary: 'Local image generation (ComfyUI)', when: 'tool' },
  { id: DEMO_IDS.workshop3d, label: 'Workshop 3D', kind: 'skill', weight: 0.9, summary: 'Builds 3D scenes you can walk around', when: 'tool' },
  { id: DEMO_IDS.gardenNote, label: 'Garden party plan', kind: 'note', weight: 0.6, summary: 'Saturday 6 pm · 20 people · lights', when: 'yesterday' },
  { id: DEMO_IDS.sofaPhoto, label: 'new sofa.jpg', kind: 'file', weight: 0.5, summary: 'Downloads · teal 3-seater', when: 'Nov 28' },
  { id: DEMO_IDS.livingRoom, label: 'Living room scene', kind: 'file', weight: 0.6, summary: 'Workshop 3D scene · 4.2 × 5.1 m', when: 'Oct 12' },
  { id: DEMO_IDS.excel, label: 'Excel', kind: 'skill', weight: 0.8, summary: 'Driven through the screen (UI Automation)', when: 'app' },
  { id: DEMO_IDS.budget, label: 'Budget.xlsx', kind: 'file', weight: 0.7, summary: 'Documents · monthly costs 2026', when: 'Nov 30' },
  { id: DEMO_IDS.winSettings, label: 'Windows Settings', kind: 'skill', weight: 0.8, summary: 'Display, sound, night light, Wi-Fi', when: 'app' },
  { id: DEMO_IDS.spotify, label: 'Spotify', kind: 'skill', weight: 0.7, summary: 'Play, pause, playlists', when: 'app' },
  { id: DEMO_IDS.chrome, label: 'Chrome', kind: 'skill', weight: 0.9, summary: 'Your browser, through Panda Bridge', when: 'app' },
];

// Made-up but realistic names, so zooming in shows what a real brain would hold.
const PEOPLE = ['Asha', 'Ben', 'Chen', 'Dana', 'Elif', 'Farah', 'Gopal', 'Hana', 'Ivan', 'Jun', 'Kiran', 'Lena', 'Mateo', 'Nina', 'Omar', 'Priya', 'Quinn', 'Ravi', 'Sara', 'Tomas', 'Uma', 'Vik', 'Wen', 'Yara', 'Zoe'];
const ROLES = ['dentist', 'accountant', 'colleague', 'neighbour', 'school', 'bank', 'gym', 'cousin', 'mechanic', 'doctor', 'friend', 'client'];
const MAIL = ['Invoice for November', 'Your order has shipped', 'Meeting notes', 'Appointment reminder', 'Rent receipt', 'Weekend plans?', 'Contract draft v3', 'School newsletter', 'Flight confirmation', 'Password changed', 'Quote for the roof', 'Re: dinner on Friday', 'Tax documents', 'Insurance renewal', 'Photos from the trip'];
const FILES = ['Passport scan.pdf', 'Car insurance 2026.pdf', 'Budget.xlsx', 'Recipe ideas.docx', 'Holiday photos', 'Payslip Oct.pdf', 'Lease agreement.pdf', 'CV 2026.docx', 'Screenshots', 'Warranty fridge.pdf', 'Kids school forms', 'Tax return 2025.pdf', 'Wedding playlist.m3u', 'Project plan.pptx'];
const TASKS = ['Renew car insurance', 'Book dentist', 'Pay electricity bill', 'Reply to the school', 'Back up photos', 'Call the bank', 'Plan the weekend trip', 'Cancel the old phone plan', 'Order printer ink', 'Fix the bike'];
const NOTES = ['Gift ideas', 'Wi-Fi password location', 'Books to read', 'Things the plumber said', 'Car service history', 'Recipe: dal', 'Garden plan', 'Questions for the doctor', 'Packing list'];
const SKILLS = ['Calendar', 'Google Drive', 'Google Tasks', 'Browser', 'Notepad', 'Voice', 'Reminders', 'Image Studio', 'Weather', 'Maps (OpenStreetMap)', 'Clipboard', 'Screenshots', 'Downloads watcher', 'PDF reader', 'Spreadsheet', 'Translate'];
const EVENTS = ['Dentist', 'Team call', 'Parent evening', 'Gym', 'Birthday: Asha', 'Car service', 'Flight to Delhi', 'Yoga', 'Dinner with Ben', 'Bin day', 'Doctor follow-up'];
const WHEN = ['today', 'yesterday', '2 days ago', 'last week', 'Nov 21', 'Nov 3', 'Oct 18', 'Sep 30', 'in 3 days', 'next week'];

function demoNode(kind: StageNodeKind, i: number, r: () => number): Pick<StageNode, 'label' | 'summary' | 'when'> {
  const p = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)];
  const when = p(WHEN);
  switch (kind) {
    case 'person': { const name = `${p(PEOPLE)} ${String.fromCharCode(65 + (i % 26))}.`; return { label: `${name} (${p(ROLES)})`, summary: `${1 + Math.floor(r() * 30)} mails · ${Math.floor(r() * 5)} events together`, when }; }
    case 'mail': return { label: p(MAIL), summary: `From ${p(PEOPLE)} · ${p(['Inbox', 'Receipts', 'Work', 'Family'])}`, when };
    case 'file': return { label: p(FILES), summary: `${p(['Documents', 'Downloads', 'Desktop', 'Google Drive'])} · ${Math.ceil(r() * 900)} KB`, when };
    case 'task': return { label: p(TASKS), summary: p(['Open', 'Waiting on a reply', 'Done', 'Due soon']), when };
    case 'note': return { label: p(NOTES), summary: p(['From a chat with Pandesh', 'Saved from a mail', 'You wrote this']), when };
    case 'skill': return { label: SKILLS[i % SKILLS.length], summary: p(['Ready', 'Connected', 'Asks before acting']), when: 'tool' };
    case 'event': return { label: p(EVENTS), summary: p(['At home', 'Online', 'City centre', 'School']), when };
    case 'folder': return { label: p(['Taxes', 'Photos', 'House', 'School', 'Projects', 'Invoices']), summary: 'Folder', when };
    case 'app': return { label: p(['Chrome', 'Excel', 'Word', 'VS Code', 'Spotify', 'Teams']), summary: 'Application', when: 'app' };
  }
}

const COUNTS: Record<StageNodeKind, number> = { person: 70, mail: 200, file: 190, task: 70, note: 90, skill: 18, event: 60, folder: 0, app: 0 };

export function demoGraph(seed = 264): StageGraph {
  const r = rng(seed);
  const nodes: StageNode[] = [...NAMED];
  const byKind = new Map<StageNodeKind, string[]>();
  for (const n of NAMED) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n.id]);
  for (const [kind, count] of Object.entries(COUNTS) as Array<[StageNodeKind, number]>) {
    for (let i = 0; i < count; i++) {
      const id = `${kind}:${i}`;
      nodes.push({ id, kind, weight: Math.pow(r(), 3), ...demoNode(kind, i, r) });
      byKind.set(kind, [...(byKind.get(kind) ?? []), id]);
    }
  }
  const pick = (k: StageNodeKind) => { const l = byKind.get(k)!; return l[Math.floor(r() * l.length)]; };
  const edges: StageGraph['edges'] = [
    { from: DEMO_IDS.landlord, to: DEMO_IDS.heatingThread }, { from: DEMO_IDS.landlord, to: DEMO_IDS.heatingReply },
    { from: DEMO_IDS.heatingThread, to: DEMO_IDS.heatingReply }, { from: DEMO_IDS.heatingReply, to: DEMO_IDS.plumberVisit },
    { from: DEMO_IDS.mailSkill, to: DEMO_IDS.heatingReply }, { from: DEMO_IDS.filesSkill, to: DEMO_IDS.downloads },
    { from: DEMO_IDS.downloads, to: DEMO_IDS.invoicesFolder }, { from: DEMO_IDS.fileTask, to: DEMO_IDS.invoicesFolder },
    { from: DEMO_IDS.repo, to: DEMO_IDS.loginRoute }, { from: DEMO_IDS.repo, to: DEMO_IDS.loginTest }, { from: DEMO_IDS.repo, to: DEMO_IDS.settingsPage },
    { from: DEMO_IDS.loginRoute, to: DEMO_IDS.loginTest }, { from: DEMO_IDS.gitTask, to: DEMO_IDS.loginTest }, { from: DEMO_IDS.vscode, to: DEMO_IDS.repo },
    { from: DEMO_IDS.opencode, to: DEMO_IDS.repo }, { from: DEMO_IDS.claudeCode, to: DEMO_IDS.repo }, { from: DEMO_IDS.opencode, to: DEMO_IDS.settingsPage },
    { from: DEMO_IDS.imageStudio, to: DEMO_IDS.gardenNote }, { from: DEMO_IDS.workshop3d, to: DEMO_IDS.livingRoom }, { from: DEMO_IDS.sofaPhoto, to: DEMO_IDS.livingRoom },
    { from: DEMO_IDS.excel, to: DEMO_IDS.budget }, { from: DEMO_IDS.budget, to: DEMO_IDS.invoices[0] }, { from: DEMO_IDS.winSettings, to: DEMO_IDS.spotify },
    ...DEMO_IDS.invoices.flatMap((id) => [{ from: DEMO_IDS.downloads, to: id }, { from: id, to: DEMO_IDS.invoicesFolder }]),
  ];
  // People write mails, mails mention files and events, tasks touch files and notes; plus a few long-range links.
  const kinds: StageNodeKind[] = ['person', 'mail', 'file', 'task', 'note', 'skill', 'event'];
  const links: Array<[StageNodeKind, StageNodeKind, number]> = [['person', 'mail', 160], ['mail', 'file', 80], ['mail', 'event', 45], ['task', 'file', 55], ['task', 'note', 40], ['skill', 'task', 30], ['person', 'event', 30], ['note', 'note', 30]];
  for (const [a, b, n] of links) for (let i = 0; i < n; i++) edges.push({ from: pick(a), to: pick(b) });
  for (let i = 0; i < 20; i++) edges.push({ from: pick(kinds[Math.floor(r() * 7)]), to: pick(kinds[Math.floor(r() * 7)]) });
  // The named nodes get some neighbours so their light spreads.
  for (const n of NAMED) for (let i = 0; i < 6; i++) edges.push({ from: n.id, to: pick(n.kind === 'person' ? 'mail' : n.kind === 'mail' ? 'person' : n.kind) });
  return { nodes, edges };
}
