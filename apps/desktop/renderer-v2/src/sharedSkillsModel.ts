/** The shared shelf of skills: what the page shows of it. No React and no calls. */
export type Agent = 'claude' | 'chatgpt' | 'hermes';
export type Source = Agent | 'library';
export type GivenState = 'no' | 'yes' | 'older' | 'changed';
export interface SharedSkill { agent: Source; category?: string; pick?: boolean; caution?: string | null; name: string; description: string; chars: number; files: number; problem: string | null; state: 'new' | 'draft' | 'active' | 'changed' }
export interface OwnSkill { id: string; name: string; description: string; private: boolean; given: Record<Agent, GivenState> }
export interface Shelf { agents: Array<{ id: Source; name: string; here: boolean }>; skills: SharedSkill[]; own: OwnSkill[] }

export const countText = (n: number): string => `${n} skill${n === 1 ? '' : 's'}`;
export const nameOf = (s: string): string => { const t = s.replace(/[-_]/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
/** At most `limit` at once: Claude alone has over a hundred. Every word must be in the name or the description. */
export function findShared(skills: readonly SharedSkill[], agent: Source | 'all', words: string, limit = 12): { shown: SharedSkill[]; total: number } {
  const want = words.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = skills.filter((s) => (agent === 'all' || s.agent === agent) && want.every((w) => `${s.name.replace(/[-_]/g, ' ')} ${s.category ?? ''} ${s.description}`.toLowerCase().includes(w)));
  return { shown: hits.slice(0, limit), total: hits.length };
}
/** "Coding · one of its best · Note: holds commands that delete", for a skill of the library. */
export const libraryText = (s: Pick<SharedSkill, 'agent' | 'category' | 'pick' | 'caution' | 'problem'>): string => s.agent !== 'library' ? '' : [s.category, s.pick ? 'one of its best' : '', s.caution && !s.problem ? `Note: ${s.caution}` : ''].filter(Boolean).join(' · ');
export const stateText = (s: Pick<SharedSkill, 'state' | 'problem'>): string => s.problem ? `Cannot be brought in: ${s.problem}.` : s.state === 'draft' ? 'Here as a suggestion. Turn it on below.' : s.state === 'active' ? 'Here and on.' : s.state === 'changed' ? 'Changed there since you brought it in.' : '';
export function giveLabel(agent: string, state: GivenState): string | null { return state === 'no' ? `Give to ${agent}` : state === 'older' ? `Give ${agent} the newer text` : state === 'yes' ? `Take back from ${agent}` : null; }
/** Asked before a skill that holds the person's own words goes to a program that thinks in the cloud. */
export const giveQuestion = (skill: OwnSkill, agent: Agent, agentName: string): string | null => !skill.private || agent === 'hermes' ? null : `"${skill.name}" was learned or made here and may hold names, folders or habits of yours. ${agentName} thinks in the cloud, so it leaves this PC when ${agentName} uses it. Give it anyway?`;
