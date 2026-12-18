/** Task Capsule: the one state word a capsule shows, computed from the same snapshot every window reads. */
import type { Snapshot } from '../bridge';
import { excerpt, type SelectionRef } from '../../../../../core/shared/selectionRef';

export type CapsuleStateKind = 'idle' | 'working' | 'needs' | 'done' | 'failed' | 'stopped';

export const CAPSULE_STATE_WORD: Record<CapsuleStateKind, string> = {
  idle: 'Idle', working: 'Working…', needs: 'Needs you', done: 'Done', failed: 'Failed', stopped: 'Stopped',
};

type SnapshotLike = Pick<Snapshot, 'running' | 'awaitingApproval' | 'activeConversationId' | 'lastTurnOutcome'> & { pendingApproval?: { conversationId?: string } | null };

/**
 * Core runs one turn at a time, so "the active conversation" is the one the live or last turn belongs to. A capsule
 * shows a state only for its own conversation; a new chat that has no conversation yet is idle.
 */
export function capsuleState(snapshot: SnapshotLike | null | undefined, conversationId: string | null): CapsuleStateKind {
  if (!snapshot || !conversationId) return 'idle';
  const mine = snapshot.activeConversationId === conversationId;
  const approvalFor = snapshot.pendingApproval?.conversationId;
  if (snapshot.awaitingApproval && (approvalFor ? approvalFor === conversationId : mine)) return 'needs';
  if (snapshot.running && mine) return 'working';
  if (mine && snapshot.lastTurnOutcome === 'completed') return 'done';
  if (mine && snapshot.lastTurnOutcome === 'failed') return 'failed';
  if (mine && snapshot.lastTurnOutcome === 'cancelled') return 'stopped';
  return 'idle';
}

/** What one Magic Wand chip says: the file or folder name, or the first ~60 characters of the selected text. */
export function chipLabel(ref: SelectionRef): string {
  return ref.kind === 'text' ? excerpt(ref.text ?? ref.name, 60) : ref.name;
}

/** The small note under a chip, when there is one. */
export function chipNote(ref: SelectionRef): string {
  if (ref.kind === 'folder') return 'folders are listed, not attached';
  if (ref.kind === 'text' && ref.meta.truncated) return 'cut to the first 8000 characters';
  return '';
}

/** The title a capsule gets from its chat: the first message, at most 60 characters. */
export function capsuleTitle(text: string | null | undefined): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 59).trimEnd()}…` : t;
}

/**
 * Living Desktop roles (owner's vision 2026-12-18): each task window shows the panda of the lineup whose role fits what the
 * task REALLY does, read from the tools its run used (then its kind and title). #21 Pandesh himself is the default.
 */
export interface CapsuleRole { panda: string; role: string }
const ROLE_BY_TOOL: Array<[RegExp, CapsuleRole]> = [
  [/^(?:web_research|governed_research|agent_reach|inspect_page|browser_|drive_search|prove_figures)/, { panda: '26', role: 'Research' }],
  [/^(?:write_file|run_command|dev_stor|verify_web_artifact|coding_|git_|apply_patch|edit_file)/, { panda: '22', role: 'Engineer' }],
  [/^(?:calendar_|google_tasks_|create_reminder|list_reminders|create_commitment|schedule_task|create_personal_app|connect_apps)/, { panda: '30', role: 'Planner' }],
  [/^(?:gmail_|mail_|revenue_)/, { panda: '28', role: 'Business' }],
  [/^(?:image_|comfyui_|blender_|video_|media_)/, { panda: '29', role: 'Artist' }],
  [/^(?:forge_spell|cast_spell|preview_spell|n8n_|mission_)/, { panda: '25', role: 'Automation' }],
  [/^(?:windows_|desktop_|screen_|list_processes|system_|pc_|open_app)/, { panda: '27', role: 'PC operations' }],
  [/^(?:read_document|document_read|create_office_document|office_|create_note)/, { panda: '23', role: 'Writer' }],
];
const ROLE_BY_WORDS: Array<[RegExp, CapsuleRole]> = [
  [/\b(?:trip|travel|flight|hotel|holiday|vacation|itinerary)\b/i, { panda: '24', role: 'Travel' }],
  [/\b(?:research|compare|find out|sources?)\b/i, { panda: '26', role: 'Research' }],
  [/\b(?:website|code|bug|tests?|build|app)\b/i, { panda: '22', role: 'Engineer' }],
  [/\b(?:plan|schedule|calendar|family|week)\b/i, { panda: '30', role: 'Planner' }],
];
export function capsuleRole(input: { panel?: string | null; appId?: string | null; title?: string | null; tools?: readonly string[] }): CapsuleRole {
  if (input.panel === 'spells') return { panda: '25', role: 'Spellbook' };
  if (input.panel === 'proofs') return { panda: '26', role: 'Proofs' };
  if (input.panel === 'watches') return { panda: '30', role: 'Watches' };
  if (input.panel === 'multiverse') return { panda: '25', role: 'Multiverse' };
  if (input.panel === 'decisions') return { panda: '28', role: 'Time Machine' };
  if (input.panel === 'observer') return { panda: '26', role: 'What I see' };
  if (input.appId) return { panda: '30', role: 'App' };
  const counts = new Map<string, { role: CapsuleRole; n: number }>();
  for (const t of input.tools ?? []) for (const [re, role] of ROLE_BY_TOOL) if (re.test(t)) { const c = counts.get(role.panda) ?? { role, n: 0 }; c.n += 1; counts.set(role.panda, c); break; }
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (top) return top.role;
  for (const [re, role] of ROLE_BY_WORDS) if (re.test(input.title ?? '')) return role;
  return { panda: '21', role: 'Pandesh' };
}

/** Real progress from the assistant's own step list: never a made-up percent. */
export function planProgress(plan: ReadonlyArray<{ status: string }> | undefined): { done: number; total: number } | null {
  if (!plan || plan.length === 0) return null;
  return { done: plan.filter((p) => p.status === 'completed').length, total: plan.length };
}
