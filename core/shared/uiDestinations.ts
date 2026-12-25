/**
 * The places in Pandesh's own window that the assistant may open with `navigate_to`, per interface. This list is the
 * only source of destinations: a place missing here is not offered to the model and cannot be "opened". Each target is
 * an instruction for the window's existing navigation (v2: its view switch, Classic: `switchSurface` and the
 * Connections tabs); each `where` is the same place in words, for the user to find it again.
 *
 * Kept free of Node APIs: Core, the desktop host and both renderers read it.
 */
export type UiSurface = 'v2' | 'classic';

export interface UiDestination {
  id: string;
  label: string;
  /** Words people use for it, to suggest the nearest real place for a request that has none. */
  keywords: readonly string[];
  targets: Partial<Record<UiSurface, string>>;
  where: Partial<Record<UiSurface, string>>;
}

export const UI_DESTINATIONS: readonly UiDestination[] = [
  { id: 'home', label: 'Home and chats', keywords: ['home', 'chat', 'chats', 'conversation', 'start'],
    targets: { v2: 'view:chat', classic: 'surface:assistant' }, where: { v2: 'Chat', classic: 'Home (left sidebar)' } },
  { id: 'bots', label: 'My Bots (Inbox Assistant, PC Manager, AI Scout, Pandesh Engineer)', keywords: ['bots', 'bot', 'assistants', 'inbox assistant', 'pc manager', 'ai scout', 'engineer', 'hermes'],
    targets: { v2: 'view:bots' }, where: { v2: 'Work → Scheduled → Bots' } },
  { id: 'google_setup', label: 'Google account setup (Gmail, Calendar)', keywords: ['google', 'gmail', 'calendar', 'oauth', 'credentials', 'client', 'account', 'sign in', 'email'],
    targets: { v2: 'view:connections', classic: 'surface:integrations/configure#google' },
    where: { v2: 'Settings → Connections', classic: 'Connections and settings (left sidebar) → Add / Configure → Google Services' } },
  { id: 'phone', label: 'Phone (pair a phone, who can reach Pandesh)', keywords: ['phone', 'mobile', 'qr', 'tailscale', 'companion', 'handy'],
    targets: { v2: 'view:connections' }, where: { v2: 'Settings → Connections → Phone' } },
  { id: 'connected_services', label: 'Connected services and their status', keywords: ['connected', 'services', 'connectors', 'connections', 'integrations', 'accounts', 'status'],
    targets: { v2: 'view:tools#connectors', classic: 'surface:integrations/connected' },
    where: { v2: 'Settings → Tools → Connectors', classic: 'Connections and settings (left sidebar) → Connected' } },
  { id: 'settings', label: 'Settings', keywords: ['settings', 'preferences', 'options', 'setup', 'configure', 'theme'],
    targets: { v2: 'view:settings', classic: 'surface:integrations/connected' },
    where: { v2: 'Settings: connections, models, tools, permissions, appearance, diagnostics', classic: 'Connections and settings (left sidebar)' } },
  { id: 'permission_mode', label: 'Permission mode (Ask / Auto / Plan only)', keywords: ['permission', 'permissions', 'mode', 'auto', 'ask', 'plan', 'approvals', 'approve'],
    targets: { v2: 'focus:permission', classic: 'focus:permission' },
    where: { v2: 'the permission menu under the message box', classic: 'the permission menu next to the model menu at the message box' } },
  { id: 'model_menu', label: 'Model choice', keywords: ['model', 'models', 'llm', 'gemma', 'qwen', 'ollama'],
    targets: { v2: 'focus:model', classic: 'focus:model' },
    where: { v2: 'the model menu under the message box', classic: 'the model menu at the message box' } },
  { id: 'tasks', label: 'Tasks and their real status', keywords: ['tasks', 'board', 'missions', 'running', 'status', 'jobs'],
    targets: { v2: 'view:board', classic: 'surface:tasks' }, where: { v2: 'Work → Active or Completed', classic: 'Tasks and missions (left sidebar)' } },
  { id: 'software_discovery', label: 'Software & Services (Software Discovery)', keywords: ['software', 'discovery', 'installed', 'updates', 'ports', 'services', 'versions', 'programs'],
    targets: { v2: 'view:software' }, where: { v2: 'Settings → Diagnostics → Software & Services' } },
  { id: 'projects', label: 'Projects', keywords: ['projects', 'project', 'repositories', 'stories'],
    targets: { v2: 'space:projects' }, where: { v2: 'Work → Projects' } },
  { id: 'team', label: 'Team (specialist agents)', keywords: ['team', 'agents', 'specialists'],
    targets: { v2: 'view:team' }, where: { v2: 'Team, opened from the Search box (Ctrl K)' } },
  { id: 'tools_skills', label: 'Tools & Skills', keywords: ['tools', 'skills', 'capabilities', 'mcp'],
    targets: { v2: 'view:tools' }, where: { v2: 'Settings → Tools' } },
  { id: 'processes', label: 'Processes Pandesh started', keywords: ['processes', 'process', 'programs running'],
    targets: { v2: 'view:processes' }, where: { v2: 'Settings → Diagnostics → Processes' } },
  { id: 'project_ports', label: 'Project Ports (configured folders: assigned port, actual listener, Start/Stop, Change Port)', keywords: ['project', 'ports', 'port', 'dev server', 'compose', 'inference', 'listener'],
    targets: { v2: 'view:projectPorts' }, where: { v2: 'Settings → Diagnostics → Project Ports' } },
  { id: 'second_brain', label: 'Second Brain (memories, notes, documents)', keywords: ['brain', 'memory', 'memories', 'notes', 'documents', 'knowledge'],
    targets: { v2: 'view:brain' }, where: { v2: 'Second Brain, opened from the Search box (Ctrl K)' } },
  { id: 'automations', label: 'Automations (recurring work: next run, last result, run now, pause)', keywords: ['automations', 'routines', 'schedule', 'recurring', 'brief'],
    targets: { v2: 'view:automations' }, where: { v2: 'Work → Scheduled → Automations' } },
  { id: 'mail_hub', label: 'Mail Hub (Outlook mail: overview, inbox, reader, Ask Pandesh, finance, career, calendar, tasks, rules, activity, settings)', keywords: ['mail', 'mail hub', 'email', 'emails', 'outlook', 'inbox', 'bills', 'invoices', 'recruiter', 'recruiters'],
    targets: { v2: 'view:mailhub' }, where: { v2: 'Mail Hub, opened from the Search box (Ctrl K) (screens open with view:mailhub#overview, inbox, reader, assistant, finance, career, calendar, tasks, rules, activity, settings)' } },
  { id: 'media_studio', label: 'Media Studio', keywords: ['media', 'images', 'image', 'studio', 'pictures'],
    targets: { v2: 'space:media' }, where: { v2: 'Media Studio, opened from the Search box (Ctrl K)' } },
  { id: 'social_studio', label: 'Social Studio', keywords: ['social', 'posts', 'drafts'],
    targets: { v2: 'space:social' }, where: { v2: 'Social Studio, opened from the Search box (Ctrl K)' } },
  { id: 'wish_to_reality', label: 'Wish to Reality', keywords: ['wish', 'goals', 'offers'],
    targets: { v2: 'space:wish' }, where: { v2: 'Work → Projects → Goals' } },
  { id: 'ai_radar', label: 'AI Radar', keywords: ['radar', 'releases', 'advisories', 'news'],
    targets: { v2: 'view:radar' }, where: { v2: 'AI Radar, opened from the Search box (Ctrl K)' } },
  { id: 'revenue', label: 'Revenue', keywords: ['revenue', 'leads', 'sales', 'money'],
    targets: { v2: 'view:revenue' }, where: { v2: 'Revenue, opened from the Search box (Ctrl K)' } },
  { id: 'cloud_providers', label: 'Free cloud providers', keywords: ['cloud', 'providers', 'openrouter', 'api key'],
    targets: { classic: 'surface:integrations/cloud' }, where: { classic: 'Connections and settings (left sidebar) → Cloud Providers' } },
];

export function parseUiSurface(value: unknown): UiSurface | undefined {
  return value === 'v2' || value === 'classic' ? value : undefined;
}

/** The destinations that really exist in this interface. */
export function destinationsFor(surface: UiSurface): UiDestination[] {
  return UI_DESTINATIONS.filter((d) => Boolean(d.targets[surface]));
}

export function destinationById(id: string): UiDestination | undefined {
  return UI_DESTINATIONS.find((d) => d.id === id);
}

/** Real places in this interface whose words overlap the request, best first (for "that does not exist; nearest is …"). */
export function nearestDestinations(request: string, surface: UiSurface, limit = 2): UiDestination[] {
  const words = new Set(String(request ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
  return destinationsFor(surface)
    .map((d) => ({ d, score: [...d.keywords, ...d.label.toLowerCase().split(/[^a-z0-9]+/)].filter((k) => k.split(' ').every((w) => words.has(w))).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ d }) => d);
}
