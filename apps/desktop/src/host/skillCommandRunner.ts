/**
 * Carries out a skill command (skillCommands.ts) against Core and keeps the one open question ("delete it?", "which one?",
 * "turn it on?"). Separate from DesktopSession so it can be tested with a fake client; the session only supplies the client,
 * the chat's conversation id and a way to open the Skills section. Nothing here grants a permission.
 */
import { learnedSummary, parseYesNo, pickFromChoices, resolveSkillName, type SkillCommand, type SkillListItem } from './skillCommands';

export interface SkillClient {
  skillsCatalog(): Promise<unknown>;
  skillAction(id: string, action: string): Promise<unknown>;
  skillsNextTurn(body: { skillId?: string; useLast?: boolean; conversationId?: string | null }): Promise<{ ok: boolean; skillId?: string; name?: string; reason?: string }>;
  skillsLearnLast(conversationId: string | null): Promise<{ ok: boolean; id?: string; message: string }>;
}

export interface SkillRunnerDeps {
  client: () => SkillClient;
  /** The conversation of the chat the person is in (null when there is none yet). */
  conversationId: () => string | null;
  openSkills: (filter: 'today' | 'all') => void;
  now?: () => number;
}

type Question =
  | { at: number; kind: 'forget'; skill: SkillListItem }
  | { at: number; kind: 'choose'; action: 'use' | 'forget'; choices: SkillListItem[] }
  | { at: number; kind: 'promote'; skill: SkillListItem };

export const QUESTION_TTL_MS = 120_000;
const ACTIVE = new Set(['learned', 'user', 'imported', 'built-in']);
const display = (s: SkillListItem): string => s.name.replace(/^Learned:\s*/i, '') || s.id;

export class SkillCommandRunner {
  private question: Question | null = null;
  constructor(private readonly deps: SkillRunnerDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }
  get hasQuestion(): boolean { return this.question !== null; }

  /** A reply to the open question as a command, or null when the message is not an answer (the question is then dropped). */
  answerFor(text: string): SkillCommand | null {
    const q = this.question;
    if (!q) return null;
    if (this.now() - q.at > QUESTION_TTL_MS) { this.question = null; return null; }
    const known = parseYesNo(text) !== null || (q.kind === 'choose' && pickFromChoices(text, q.choices) !== null);
    if (!known) { this.question = null; return null; }
    return { action: 'answer', text };
  }

  private async rows(): Promise<Array<SkillListItem & { learnedAt: string | null }>> {
    const cat = await this.deps.client().skillsCatalog() as { rows?: Array<{ id: string; name: string; status: string; learnedAt: string | null }> };
    return (cat.rows ?? []).map((r) => ({ id: r.id, name: r.name, status: r.status, learnedAt: r.learnedAt }));
  }

  private startForget(skill: SkillListItem): string {
    this.question = { at: this.now(), kind: 'forget', skill };
    return `Delete the skill ${display(skill)}? It goes to the recycle folder and can be restored from Skills. Say yes to confirm.`;
  }

  async run(cmd: SkillCommand): Promise<string> {
    const client = this.deps.client();
    if (cmd.action === 'answer') {
      const q = this.question;
      this.question = null;
      if (!q) return 'There is nothing to confirm right now.';
      if (q.kind === 'choose') {
        const pick = pickFromChoices(cmd.text, q.choices);
        if (!pick) return 'I did not catch which one. Nothing was changed.';
        return q.action === 'use' ? this.run({ action: 'use', name: pick.id }) : this.startForget(pick);
      }
      if (parseYesNo(cmd.text) !== 'yes') return q.kind === 'forget' ? 'Okay, I kept the skill.' : 'Okay, it stays a suggestion. You can turn it on in Skills.';
      if (q.kind === 'forget') { await client.skillAction(q.skill.id, 'delete'); return `Done. ${display(q.skill)} is in the recycle folder; you can restore it from Skills.`; }
      await client.skillAction(q.skill.id, 'promote');
      return `${display(q.skill)} is on. I will suggest it for similar requests, and every step still asks first when it changes something.`;
    }
    if (cmd.action === 'learned') return learnedSummary(await this.rows(), cmd.today);
    if (cmd.action === 'show_today') {
      const text = learnedSummary(await this.rows(), true);
      this.deps.openSkills('today');
      return `${text} I opened the Skills section.`;
    }
    if (cmd.action === 'save_last') {
      const r = await client.skillsLearnLast(this.deps.conversationId());
      if (!r.ok || !r.id) return r.message;
      const row = (await this.rows()).find((x) => x.id === r.id);
      if (row && ACTIVE.has(row.status)) return r.message;
      this.question = { at: this.now(), kind: 'promote', skill: row ?? { id: r.id, name: r.id, status: 'suggested' } };
      return `${r.message} Want me to turn it on?`;
    }
    if (cmd.action === 'use_last') {
      const r = await client.skillsNextTurn({ useLast: true, conversationId: this.deps.conversationId() });
      if (r.ok) return `Okay. For your next request I will follow ${display({ id: r.skillId ?? '', name: r.name ?? '', status: 'learned' })} again.`;
      return r.reason === 'not_active' ? 'The skill I used last is switched off, so I cannot use it.' : 'I have not used a skill yet, so there is no last time to repeat.';
    }
    const rows = await this.rows();
    if (cmd.action === 'use') {
      const found = resolveSkillName(cmd.name, rows.filter((r) => ACTIVE.has(r.status)));
      if (found.kind === 'none') return `I do not have a skill called ${cmd.name}.`;
      if (found.kind === 'many') {
        this.question = { at: this.now(), kind: 'choose', action: 'use', choices: found.skills };
        return `Which one: ${found.skills.map((s, i) => `${i + 1}, ${display(s)}`).join('; ')}?`;
      }
      const r = await client.skillsNextTurn({ skillId: found.skill.id, conversationId: this.deps.conversationId() });
      return r.ok ? `Okay. For your next request I will follow ${display(found.skill)}.` : `I could not use ${display(found.skill)}: it is not active.`;
    }
    const found = resolveSkillName(cmd.name, rows.filter((r) => r.status !== 'built-in'));
    if (found.kind === 'none') return `I do not have a skill called ${cmd.name}.`;
    if (found.kind === 'many') {
      this.question = { at: this.now(), kind: 'choose', action: 'forget', choices: found.skills };
      return `Which one should I forget: ${found.skills.map((s, i) => `${i + 1}, ${display(s)}`).join('; ')}?`;
    }
    return this.startForget(found.skill);
  }
}
