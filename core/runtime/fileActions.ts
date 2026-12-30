/**
 * move_file, copy_file and delete_file: one way for all three, for one file or a list of them. Looked at, shown on a card, checked
 * again, done, and read back from the disk. The engine gives what belongs to the turn (its folder, its permissions, its card).
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CallVerification } from './turnOutcome';
import { verifyFileCopy, verifyFileMove } from './callVerifiers';
import { batchCard, fitsOneCard, isBatch, itemsOf, runBatch, type BatchTool } from './fileBatch';
import { commitFile, diskState, moveFile, noteRemoval, type UndoPlace } from './fileCommit';
import { describeFileMove, planFileMove, type FileMovePlan } from './fileMove';
import type { RecycleResult } from './recycleBin';
import type { Args } from './toolPipeline';
import type { StepStore } from './toolSteps';

/** A larger file is only in the Recycle Bin. */
const KEPT_AT_MOST = 64 * 1024 * 1024;

type Plan = Extract<FileMovePlan, { ok: true }>;
interface Target { from: string; to: string | null; relFrom: string; plan: Plan | null }
export type Allowed = { outcome: 'approved'; approvalId?: string } | { outcome: 'rejected' } | { outcome: string; why: string };
export interface ToolReply { content: Array<{ type: 'text'; text: string }>; details?: Args; isError?: true }

export interface FileActionHost {
  workspace: string | null;
  requestText: string;
  /** Full Access is on for this turn. */
  anywhere: () => boolean;
  planOnly: () => boolean;
  readOnly: () => boolean;
  authorized: (p: string) => boolean;
  fullAccess: (tool: string, args: Args) => boolean;
  protectedReason: (p: string) => string | null;
  /** The card. `mustAsk`: no standing permission answers it. */
  approve: (summary: Args, mustAsk: boolean) => Promise<Allowed>;
  /** Whether a standing permission covers this one action by itself. */
  covered: (summary: Args) => boolean;
  note: (event: string, metadata: Args) => void;
  /** Where the undo record goes. */
  undo: UndoPlace;
  moved: (to: string) => void;
  verified: (v: CallVerification, plan: Plan) => CallVerification;
  recycle: (file: string) => Promise<RecycleResult>;
  steps: () => StepStore;
  /** Runs one item as a call of its own, with its own record. */
  single: (tool: BatchTool, item: Args) => Promise<{ ok: boolean; text: string }>;
  stopped: () => boolean;
}

const WORDS = {
  move_file: { no: 'NOT MOVED', done: 'renamed or moved', event: 'file_move_refused' },
  copy_file: { no: 'NOT COPIED', done: 'copied', event: 'file_copy_refused' },
  delete_file: { no: 'NOT DELETED', done: 'deleted', event: 'file_delete_refused' },
} as const;

/** What a file is right now: the digest of its contents, or what stands in its place. */
const stateOf = (file: string): string => { const s = diskState(file); return s.kind === 'file' ? s.sha256 : s.kind; };

export class FileActions {
  /** What the person said yes to on the card of a list: the exact places, and what each file was then. */
  private grant: { approvalId?: string; files: Map<string, string> } | null = null;
  constructor(private readonly host: FileActionHost) {}

  async run(tool: BatchTool, args: Args): Promise<ToolReply> { return isBatch(args) ? this.list(tool, args) : this.one(tool, args); }

  private key(tool: BatchTool, t: Target): string { return JSON.stringify([tool, t.from.toLowerCase(), t.to?.toLowerCase() ?? null]); }

  /** Where the file is and where it goes, or why it cannot be done; reads the disk, changes nothing. */
  private look(tool: BatchTool, args: Args): Target | { text: string; reason: string } {
    const { host } = this; const w = WORDS[tool];
    let target: Target;
    if (tool === 'delete_file') {
      const given = String(args.path ?? '').trim();
      const no = (reason: string, detail: string) => ({ reason, text: `${w.no}: ${detail} Nothing was changed.` });
      if (!given) return no('missing argument', 'delete_file needs the file (path).');
      if (!host.workspace && !(host.anywhere() && path.isAbsolute(given))) return no('no folder selected', 'no folder is selected for this conversation, so there is no file Pandesh may delete.');
      const root = path.resolve(host.workspace ?? path.dirname(given)); const from = path.resolve(root, given);
      // A name that only begins with two dots ("..notes.txt") is inside the folder; only a real ".." step leaves it.
      const rel = path.relative(root, from); const inside = Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel);
      if (!inside && !host.anywhere()) return no('outside the selected folder', `${given} is outside the selected folder ${root}.`);
      const relFrom = inside ? rel.replace(/\\/g, '/') : from;
      let stat: fs.Stats;
      try { stat = fs.lstatSync(from); } catch { return no('does not exist', `${relFrom} does not exist in ${root}. Use list_directory to see the real file names.`); }
      if (stat.isDirectory()) return no('is a folder', `${relFrom} is a folder. delete_file deletes files; name the files in it.`);
      if (!stat.isFile()) return no('is not a regular file', `${relFrom} is not a regular file.`);
      target = { from, to: null, relFrom, plan: null };
    } else {
      const plan = planFileMove({ from: args.from, to: args.to, workspaceRoot: host.workspace, anywhere: host.anywhere() });
      if (!plan.ok) return { text: plan.text, reason: plan.reason };
      target = { from: plan.from, to: plan.to, relFrom: plan.relFrom, plan };
    }
    if (host.planOnly()) return { reason: 'Plan Only', text: `NOT DONE (Plan Only mode): ${tool} would change something, so nothing was ${w.done}. Describe this step in the plan instead.` };
    if (host.readOnly()) return { reason: 'read-only folder', text: `NOT DONE (read-only folder): the user let Pandesh read this folder but not change it, so nothing was ${w.done}. The user can allow changes and ask again.` };
    // Where the paths really land (a junction inside the folder that points elsewhere is not the folder).
    if ((!host.authorized(target.from) || (target.to !== null && !host.authorized(path.dirname(target.to)))) && (tool === 'delete_file' || !host.fullAccess(tool, { from: target.from, to: target.to }))) return { reason: 'outside every authorized folder', text: `${w.no}: the file${target.to ? ' or its new place' : ''} is outside the authorized folder. Nothing was changed.` };
    for (const p of [target.from, ...(target.to ? [target.to] : [])]) {
      const reason = host.protectedReason(p);
      if (reason) return { reason, text: `${w.no}: "${path.basename(p)}" cannot be ${w.done}: ${reason}. Nothing was changed.` };
    }
    return target;
  }

  private summary(tool: BatchTool, t: Target, what: string): Args {
    const { workspace } = this.host;
    const more = tool === 'delete_file' ? 'It goes to the recycle bin. Pandesh also keeps a copy for 30 days, so that you can say "bring it back".'
      : tool === 'copy_file' ? `The original stays where it is and nothing is overwritten (${t.plan!.relTo} does not exist yet).`
        : `The file's contents stay as they are and nothing is overwritten (${t.plan!.relTo} does not exist yet).`;
    return { toolName: tool, filePath: t.from, arguments: t.to ? { from: t.from, to: t.to } : { path: t.from }, workspaceRoot: workspace, cardText: `Pandesh wants to ${what} in ${workspace}.\n${more}` };
  }

  private async one(tool: BatchTool, args: Args): Promise<ToolReply> {
    const { host } = this; const w = WORDS[tool];
    const refuse = (text: string, reason: string): ToolReply => {
      host.note(w.event, { ...(tool === 'delete_file' ? { path: String(args.path ?? '') } : { from: String(args.from ?? ''), to: String(args.to ?? '') }), reason });
      return { content: [{ type: 'text', text }], details: { success: false, error: reason }, isError: true };
    };
    const t = this.look(tool, args);
    if ('reason' in t) return refuse(t.text, t.reason);
    const { plan } = t;
    const what = !plan ? `delete ${t.relFrom}` : tool === 'move_file' ? describeFileMove(plan) : `copy ${plan.relFrom} to ${plan.relTo}${plan.createsFolder ? ' (the folder is created)' : ''}`;
    const granted = this.grant?.files.get(this.key(tool, t));
    const shown = granted ?? stateOf(t.from);
    const outcome: Allowed = granted !== undefined ? { outcome: 'approved', approvalId: this.grant?.approvalId } : await host.approve(this.summary(tool, t, what), tool === 'delete_file');
    if (outcome.outcome === 'rejected') return refuse(`Not done: the user did not approve this (${what}). Nothing was changed. Ask the user how to proceed.`, 'the user declined');
    if (outcome.outcome !== 'approved') return refuse(`Not done: ${'why' in outcome ? outcome.why : 'no answer was recorded'}. Nothing was changed. The request can be made again.`, `approval ${outcome.outcome}`);
    if (stateOf(t.from) !== shown) return refuse(`${w.no}: ${t.relFrom} changed while the approval card was open, so the approval no longer describes it. Nothing was changed; tell the user why.`, 'the file changed while the approval card was open');
    const approvalId = ('approvalId' in outcome ? outcome.approvalId : null) ?? null;
    if (!plan) {
      // "That was a mistake, bring it back": the bin alone could only be opened by the person (live run, 30 December 2026).
      let old: Buffer | null = null; try { const s = fs.statSync(t.from); if (s.size <= KEPT_AT_MOST && !(s.size > 4096 && s.blocks === 0)) old = fs.readFileSync(t.from); } catch { /* it goes without a copy */ }
      const gone = await host.recycle(t.from);
      if (!gone.ok) return refuse(`${gone.happened === 'unknown' ? 'NOT VERIFIED' : w.no}: ${t.relFrom}: ${gone.why}. ${gone.happened === 'unknown' ? 'Check the folder with list_directory, and tell the user exactly this.' : 'Nothing was changed.'}`, gone.why);
      host.note('file_recycled', { path: t.from, approvalId });
      const title = `Deleted ${t.relFrom}`; const undoId = old ? noteRemoval(t.from, old, host.undo) : null;
      return { content: [{ type: 'text', text: `${title} (checked: it is gone from the folder and lies in the recycle bin, from where the user can put it back).${undoId ? ` ${title} — undo available (receipt ${undoId}).` : ''}` }],
        details: { success: true, output: t.from, activity: { kind: 'tool', title, path: t.relFrom }, verification: { ok: true, checks: [{ name: 'file_gone', ok: !fs.existsSync(t.from) }, { name: 'in_recycle_bin', ok: true }] } } };
    }
    const done = tool === 'move_file' ? moveFile({ from: plan.from, to: plan.to, believed: { sha256: shown }, undo: host.undo })
      : commitFile({ path: plan.to, content: { file: plan.from, copyOf: true }, believed: 'absent', intent: 'create', undo: host.undo });
    if (!done.ok) return refuse(done.message.replace('NOT WRITTEN', done.code === 'unverified' ? 'NOT VERIFIED' : w.no), done.code);
    host.moved(plan.to);
    host.note(tool === 'move_file' ? 'file_moved' : 'file_copied', { from: plan.from, to: plan.to, kind: plan.kind, bytes: done.bytes, approvalId });
    const title = tool === 'copy_file' ? `Copied ${plan.relFrom} to ${plan.relTo}` : plan.kind === 'rename' ? `Renamed ${path.basename(plan.from)} to ${path.basename(plan.to)}` : `Moved ${plan.relFrom} to ${plan.relTo}`;
    const seen = tool === 'copy_file' ? ` and ${plan.relFrom} is still in place` : plan.caseOnly ? '' : `, ${plan.relFrom} is gone`;
    return {
      content: [{ type: 'text', text: `${title} (checked on disk: ${plan.relTo} is there with the same ${done.bytes} bytes${seen}).${done.undoId ? ` ${title} — undo available (receipt ${done.undoId}).` : ''}${tool === 'move_file' && done.note ? ` ${done.note}` : ''}` }],
      details: { success: true, output: plan.to, activity: { kind: 'tool', title, path: plan.relTo }, verification: tool === 'copy_file' ? verifyFileCopy(plan, host.requestText) : host.verified(verifyFileMove(plan, { bytes: done.bytes, sha256: done.after }, host.requestText), plan) },
    };
  }

  private async list(tool: BatchTool, args: Args): Promise<ToolReply> {
    const { host } = this;
    const { report, text } = await runBatch({
      tool, items: itemsOf(tool, args), folder: host.workspace, store: host.steps(), stopped: host.stopped,
      cannot: (item) => { const t = this.look(tool, item); return 'reason' in t ? t.text.replace(/^NOT [A-Z]+(?: \([^)]*\))?: /, '').replace(/ Nothing was changed\.$/, '') : null; },
      allow: async (items) => {
        const all = items.map((i) => this.look(tool, i)).filter((t): t is Target => !('reason' in t));
        // A standing permission that covers each of them answers for each of them, as for single calls.
        if (tool !== 'delete_file' && all.every((t) => host.covered(this.summary(tool, t, '')))) return items.length;
        const shown = all.map((t) => (t.plan ? { from: t.relFrom, to: t.plan.relTo } : { path: t.relFrom }));
        const targets = all.slice(0, fitsOneCard(tool, shown, host.workspace));
        const files = new Map(targets.map((t) => [this.key(tool, t), stateOf(t.from)]));
        const outcome = await host.approve({ toolName: tool, arguments: { files: targets.length, sha256: crypto.createHash('sha256').update([...files].flat().join('\n')).digest('hex') }, workspaceRoot: host.workspace, cardText: batchCard(tool, shown.slice(0, targets.length), host.workspace) }, true);
        if (outcome.outcome === 'approved') { this.grant = { approvalId: 'approvalId' in outcome ? outcome.approvalId : undefined, files }; return targets.length; }
        return outcome.outcome === 'rejected' ? 'the user did not approve this. Ask the user how to proceed' : 'why' in outcome ? outcome.why : 'no answer was recorded';
      },
      one: async (item) => {
        const r = await host.single(tool, item);
        return r.ok ? { ok: true } : { ok: false, why: r.text.replace(/^NOT [A-Z]+: /, ''), ...(r.text.startsWith('NOT VERIFIED') ? { happened: 'unknown' as const } : {}) };
      },
    }).finally(() => { this.grant = null; });
    const ok = report.state === 'done';
    return { content: [{ type: 'text', text }], details: { success: ok, partsRecorded: true, progressed: report.steps.some((s) => s.state === 'done' && !s.earlier), steps: report.steps.map((s) => ({ label: s.label, state: s.state })) }, ...(ok ? {} : { isError: true as const }) };
  }
}
