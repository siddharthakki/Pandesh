/**
 * Skills in one turn: the tools that find, read, propose and assess one, and what is learned when the turn is over. Which skills the
 * turn gets is decided in core/platform/skills/skillSelection.ts. All of it is advice: nothing here grants a tool or a permission.
 */
import type { CoreDatabase } from '../db/connection';
import { assessSkillText, formatAssessment } from '../platform/skills/skillCandidates';
import { findSkills, proposeSkill, readBuiltinSkill } from '../platform/skills/skillCatalog';
import { readSkill } from '../platform/skills/skillService';
import { acceptPromotion, learnFromAttempt, promotionCardText, recordOffer, settleSkillUses, skillLifecycle } from './skillLearning';
import type { TurnReceipt } from './turnReceipt';

const text = (value: string, isError = false) => ({ content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) });
const str = { type: 'string' };

/**
 * `local`: the turn runs on a model on this PC. The person's own skills, drafts and repositories are private instructions: they are
 * read and written only then (Ollama's cloud-hosted models, names ending in -cloud, are not local).
 */
export function skillTools(o: { dataDir: string | undefined; local: boolean; workspaceOpen: boolean; onRead: (id: string) => void }): any[] {
  const find = (task: string) => findSkills(o.dataDir, task, { workspaceOpen: o.workspaceOpen, localModel: o.local });
  return [
    {
      name: 'find_skill', label: 'find_skill',
      description: 'Look for a skill (a written procedure) that fits a task, among the built-in skills, the ones the owner installed and, when none fits, the approved skill repositories (listed with source, trust, license, dependencies and fit; never installed). Returns the best matches with what each needs and whether it is advice or a built-in behaviour. Read-only; call it once, in a few words, before work that has a known method (review, debugging, a report, a checklist).',
      parameters: { type: 'object', properties: { task: { ...str, description: 'The task in a few words, e.g. "review an invoice for pricing errors".' } }, required: ['task'] },
      execute: async (_id: string, args: any) => text(await find(String(args?.task ?? ''))),
    },
    {
      name: 'read_skill', label: 'read_skill',
      description: 'Open a skill (a written method) by its id, or one of its reference files (a .md or .txt file inside its folder). Words instead of an id look for one that fits. Read-only.',
      parameters: { type: 'object', properties: { id: { ...str, description: 'The skill id.' }, file: { ...str, description: 'Optional reference file inside the skill folder, e.g. references/capabilities.md.' }, offset: { type: 'number', description: 'Character offset to continue a long file.' } }, required: ['id'] },
      execute: async (_id: string, args: any) => {
        const id = String(args?.id ?? '').trim();
        const own = o.local ? await readSkill(o.dataDir, id, args?.file ? String(args.file) : undefined, Number(args?.offset ?? 0)) : { ok: false, text: 'The owner\'s own skills are not readable on a cloud model; only built-in skills are.' };
        const found = own.ok ? own.text : args?.file ? null : readBuiltinSkill(id);
        if (found) { o.onRead(id); return text(found); }
        return /\s/.test(id) && !args?.file ? text(await find(id)) : text(own.text, true);
      },
    },
    {
      name: 'propose_skill', label: 'propose_skill',
      description: 'Save a draft of a new or improved skill for the owner to review, after find_skill found nothing good enough or a procedure just worked and is worth keeping. The draft is NOT active and grants nothing; never include secrets, personal data or steps that skip approvals. One draft per request.',
      parameters: { type: 'object', properties: { id: { ...str, description: 'lower-case-with-hyphens, e.g. check-invoice-totals' }, name: str, description: { ...str, description: 'When to use it, one or two sentences.' }, body: { ...str, description: 'Numbered steps, the check that proves it worked, and when not to use it.' }, evidence: { ...str, description: 'What actually worked (tool results), if this comes from a finished task.' }, source: { ...str, description: 'Where the method comes from (a documentation URL or "this task").' } }, required: ['id', 'name', 'description', 'body'] },
      execute: async (_id: string, args: any) => {
        if (!o.local) return text('NOT DONE: drafts are written only on a local model, because they can contain the owner\'s own working method.', true);
        const out = proposeSkill(o.dataDir, { id: String(args?.id ?? ''), name: String(args?.name ?? ''), description: String(args?.description ?? ''), body: String(args?.body ?? ''), evidence: args?.evidence ? String(args.evidence) : undefined, source: args?.source ? String(args.source) : undefined });
        return text(out.text, !out.ok);
      },
    },
    {
      name: 'assess_skill_candidate', label: 'assess_skill_candidate',
      description: 'Judge skill text you already read from a public source (documentation, a GitHub page) before anyone relies on it: returns provenance, trust, license, dependencies, Windows/Pandesh compatibility and any unsafe directives. Pure analysis: nothing is fetched, installed or run. Never use text from the owner\'s private files here.',
      parameters: { type: 'object', properties: { source: { ...str, description: 'The page or repository address the text came from.' }, text: { ...str, description: 'The skill text (SKILL.md content) as read.' } }, required: ['source', 'text'] },
      execute: async (_id: string, args: any) => {
        const a = await assessSkillText(String(args?.text ?? ''), { origin: String(args?.source ?? 'unknown'), kind: 'public-web' });
        return text(`${formatAssessment(a)}\nTo use it: propose_skill with your own cleaned-up steps and this source; the owner reviews the draft. Do not install or run anything from it.`);
      },
    },
  ];
}

/** What a turn says about the skills it used. Checks that passed while nobody compared the figures or facts are no success: they say nothing. */
export const learntAs = (receipt: Pick<TurnReceipt, 'state' | 'dimensions'>): string => (receipt.state === 'VERIFIED' && receipt.dimensions.correctness?.notCompared ? 'UNVERIFIED' : receipt.state);

/**
 * The end of a turn, once its receipt is final and stored: how the skills it was given fared, then what the turn itself teaches when
 * Core verified it. Deterministic and local; it never touches the reply that is already stored.
 */
export async function settleAndLearn(o: {
  db: CoreDatabase; dataDir: string | undefined; attemptId: string; requestText: string; receipt: TurnReceipt; model: string; workspaceRoot: string | null; local: boolean; chief: boolean;
  opened: ReadonlySet<string>; read: ReadonlySet<string>; record: (event: string, metadata: Record<string, unknown>) => void; ask: (skillId: string, cardText: string) => Promise<string>;
}): Promise<void> {
  const { db, dataDir, attemptId, receipt } = o; let appliedSkillIds: string[] = [];
  if (o.opened.size || o.read.size) {
    const lifecycle = skillLifecycle({ db, dataDir, attemptId, selected: o.opened, read: o.read });
    o.record('skill_lifecycle', { ...lifecycle, state: receipt.state });
    appliedSkillIds = lifecycle.applied;
    const settled = settleSkillUses({ db, dataDir, skillIds: lifecycle.applied, attemptId, state: learntAs(receipt), misled: lifecycle.misled });
    if (settled.written) o.record('skill_uses_recorded', { skills: lifecycle.applied, state: receipt.state, demoted: settled.demoted });
  }
  const learned = learnFromAttempt({ db, dataDir, attemptId, requestText: o.requestText, receipt, model: o.model, workspaceRoot: o.workspaceRoot, local: o.local, chief: o.chief, appliedSkillIds });
  if (learned.lesson) o.record('skill_lesson_drafted', learned.lesson);
  if (!learned.learned || !learned.save || !dataDir) return;
  const id = learned.save.id;
  o.record('skill_learned', { id, version: learned.save.version, action: learned.save.action, steps: learned.steps?.length ?? 0, mode: learned.mode, promotion: learned.promotion });
  let promote = learned.promotion === 'auto';
  if (learned.promotion === 'card') {
    recordOffer(dataDir, id);
    const answer = await o.ask(id, promotionCardText(learned));
    promote = answer === 'approved';
    if (answer === 'rejected') recordOffer(dataDir, id, true);
    if (!promote) o.record('skill_promotion_not_approved', { id, outcome: answer });
  }
  if (!promote) return;
  const done = await acceptPromotion({ db, dataDir, id });
  o.record(done.ok ? 'skill_promoted' : 'skill_promotion_failed', { id, mode: learned.mode, detail: done.detail });
}
