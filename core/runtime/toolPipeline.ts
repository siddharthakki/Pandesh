/**
 * The one way every tool call goes, whoever makes it: the model's call or Core's own, a native tool or a capability.
 *
 *  1. normalize   the arguments get the form the tool's schema wants, as far as they have one meaning (toolCallRepair.ts).
 *  2. check       the schema, then the tool's own `check`: no side effects, always before a card. A refusal names the field, what
 *                 is wrong, the form that is right, and an example.
 *  3. policy      an ordered list of rules as data (toolPolicies.ts): change the arguments, use another tool, already done, refuse.
 *  4. permission  the tool's own card or the governed dispatch; nothing here approves anything.
 *  5. execute     once for each admitted call. A call of several steps records them (toolSteps.ts) and goes on where it broke off.
 *  6. verify      the tool's own read-back; `resultText` gives every result the same beginning: what is done comes first.
 *
 * `adopt` replaces the `execute` of every tool, so that nothing can run a tool around the pipeline: a call that was neither admitted
 * by `admit` nor started by `core` does not run.
 */
import { onlyRemarks, unknownFields, unknownFieldText } from './toolShapes';
import type { QualityHolds } from './holds';
import { isConsequentialTool } from './turnOutcome';
import { takeUnreadable } from './unreadableCall';
import { isDeepStrictEqual } from 'node:util';
import { normalizeArguments, type RepairableTool, type ToolArgumentRepairKind } from './toolCallRepair';

export type Args = Record<string, unknown>;
export interface PipelineCall { tool: string; args: Args }

/** Why a call cannot do anything, in one form for every tool. */
export interface ToolProblem { field?: string; wrong: string; right?: string; example?: unknown }
export function problemText(toolName: string, p: ToolProblem): string {
  const example = p.example === undefined ? '' : ` Example: ${toolName} ${typeof p.example === 'string' ? p.example : JSON.stringify(p.example)}.`;
  return `NOT DONE: ${p.field ? `"${p.field}": ` : ''}${p.wrong.replace(/[.\s]+$/, '')}.${p.right ? ` Right: ${p.right.replace(/[.\s]+$/, '')}.` : ''}${example} Nothing was done and no approval was asked.`;
}

/** What a policy says about a call. No answer (null) means that it has nothing to say. */
export type Verdict = (
  /** The call goes on with these arguments. */
  | { kind: 'args'; args: Args; note: string }
  /** Core knows the right call: this tool is used instead, through every rule and card of its own. */
  | { kind: 'use'; tool: string; args: Args; note: string }
  /** Nothing is run, because it is done. `record`: it counts as done for this turn. */
  | { kind: 'done'; reason: string; record?: { replayedFrom: string } }
  | { kind: 'refuse'; reason: string; terminate?: boolean }
) & { /** For the event this leaves; `event` when it is not the policy's own. */ event?: string; meta?: Args };

export interface Policy<Turn> {
  id: string;
  /** The event a verdict of this policy leaves, so that every rule's use can be counted. */
  event?: string;
  /** The tools it is about; all when absent. */
  tools?: readonly string[];
  decide: (call: PipelineCall, turn: Turn) => Verdict | null | Promise<Verdict | null>;
  /** A rule about quality: it refuses the same step once (holds.ts). What the answer says when the step then goes through; null where the second time would lose something, and the rule stays hard. */
  once?: (call: PipelineCall, turn: Turn) => { about: string; doubt: string } | null;
}

export interface Decision { call: PipelineCall; notes: string[]; stop?: Extract<Verdict, { kind: 'done' | 'refuse' }>; by?: string }

/** A call may be turned into another one this often; then the last form stands. */
const MAX_TURNS = 3;

/** Walks the policies in order. A changed call begins again at the top, so that no rule is passed by. */
export async function decide<Turn>(policies: readonly Policy<Turn>[], first: PipelineCall, turn: Turn, noted: (policy: Policy<Turn>, verdict: Verdict, call: PipelineCall) => void = () => undefined, holds?: QualityHolds): Promise<Decision> {
  let call = first; const notes: string[] = []; const used = new Set<string>();
  again: for (;;) {
    for (const policy of policies) {
      if (policy.tools && !policy.tools.includes(call.tool)) continue;
      const verdict = await policy.decide(call, turn);
      if (!verdict) continue;
      const once = verdict.kind === 'refuse' && holds ? policy.once?.(call, turn) : null;
      if (once && !holds!.hold(policy.id, once.about, once.doubt)) continue;
      if (verdict.kind === 'done' || verdict.kind === 'refuse') { noted(policy, verdict, call); return { call, notes, stop: verdict, by: policy.id }; }
      // The same policy changes a call once; two policies cannot send a call to and fro.
      if (used.has(policy.id) || used.size >= MAX_TURNS) continue;
      used.add(policy.id); if (verdict.note) notes.push(verdict.note); noted(policy, verdict, call);
      call = { tool: verdict.kind === 'use' ? verdict.tool : call.tool, args: verdict.args };
      continue again;
    }
    return { call, notes };
  }
}

const SAYS_STATE = /^(?:NOT |DONE\b|PARTLY |STILL RUNNING\b|SERVER RUNNING\b|STOPPED\b|FAILED\b|Error|Refused|Could not|Validation failed|Check failed|Not run)/;
/**
 * The one beginning of every result. A failed call says so in its first words, once; what Core changed about the call is told after
 * the result, so that the result itself stays as the tool wrote it.
 */
export function resultText(text: string, failed: boolean, notes: readonly string[] = []): string {
  let out = text.replace(/^(NOT DONE[^:\n]{0,60}: )(?:NOT DONE: )+/, '$1').replace(/^NOT DONE: (?=NOT [A-Z]+(?: [A-Z]+)*(?: \([^)]*\))?: )/, '');
  if (failed && !SAYS_STATE.test(out.trimStart())) out = `NOT DONE: ${out}`;
  return notes.length ? `${out}\n\n[Pandesh about this call: ${notes.join('; ')}]` : out;
}

/** A tool as the engine holds it. */
export interface PipelineTool extends RepairableTool {
  execute: (id: string, args: Args, ...rest: unknown[]) => Promise<any>;
  prepareArguments?: (args: unknown) => unknown;
  /** The library runs a step's calls at the same time only when none of them is 'sequential'. */
  executionMode?: 'sequential' | 'parallel';
  /** Step 2: the reason that this call cannot do anything, without side effects. */
  check?: (args: Args) => ToolProblem | null;
  /** Arguments that are right, for the example in a refusal. */
  example?: Args;
  /** It has an effect (the registry's own word for a capability). */
  consequential?: boolean;
}

const TYPE_WORD: Record<string, unknown> = { string: 'text', number: 1, integer: 1, boolean: true, array: [], object: {} };
/** A short example of a right call: the tool's own, or its required parameters. */
function exampleOf(tool: PipelineTool): string {
  if (tool.example) return JSON.stringify(tool.example);
  const schema = tool.parameters as { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] } | undefined;
  return JSON.stringify(Object.fromEntries((schema?.required ?? []).map((k) => { const p = schema?.properties?.[k]; return [k, p?.enum?.[0] ?? (p?.type === 'string' ? `<${k}>` : TYPE_WORD[p?.type ?? ''] ?? null)]; })));
}

/** What a call carried, without its contents: "output (text), sheets (list of 1: type (text), data (list of 2))". */
function outlineOf(value: unknown, depth = 0): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'no fields';
  const kind = (v: unknown): string => {
    if (Array.isArray(v)) { const first = v[0]; return `list of ${v.length}${depth < 2 && first && typeof first === 'object' && !Array.isArray(first) ? `: ${outlineOf(first, depth + 1)}` : Array.isArray(first) ? ', each a list' : ''}`; }
    if (v === null) return 'null';
    return typeof v === 'object' ? (depth < 2 ? outlineOf(v, depth + 1) : 'object') : typeof v === 'string' ? 'text' : typeof v;
  };
  const keys = Object.keys(value);
  return keys.slice(0, 10).map((k) => `${k.slice(0, 40)} (${kind((value as Args)[k])})`).join(', ') || 'no fields';
}

export interface PipelineHost {
  /** The library's schema validation: returns the arguments, or throws with its reasons. */
  validate?: (tool: PipelineTool, args: unknown) => unknown;
  /** Right before a tool starts, for every call: the reason that nothing runs any more (a stop, the step limit), or null. */
  halted: (tool: string) => { text: string; details?: Args } | null;
  /** One more tool starts. */
  started: (tool: string) => void;
  note: (event: string, metadata: Args) => void;
}

interface Admitted { call: PipelineCall; changed: boolean; notes: string[]; runs: number }

export class ToolPipeline {
  private readonly raw = new Map<string, PipelineTool['execute']>();
  private readonly admitted = new Map<string, Admitted>();
  private readonly own = new Map<string, boolean>();
  private readonly refusals = new Map<string, number>();
  private serial = 0;
  /** `together`: lookups that may run at the same time as each other. Every other tool keeps its turn. */
  constructor(private readonly tools: () => readonly PipelineTool[], private readonly host: PipelineHost, private readonly together: ReadonlySet<string> = new Set()) {}

  /** Every tool runs through here from now on. */
  adopt(): void {
    this.oneOfEachName();
    for (const tool of this.tools()) {
      if (tool) tool.executionMode = this.together.has(tool.name) && !tool.consequential && !isConsequentialTool(tool.name) ? 'parallel' : 'sequential';
      if (typeof tool?.execute !== 'function' || this.raw.has(tool.name)) continue;
      this.raw.set(tool.name, tool.execute.bind(tool));
      tool.execute = (id, args, ...rest) => this.execute(tool, id, args, rest);
      const own = tool.prepareArguments?.bind(tool);
      tool.prepareArguments = (args) => this.form(tool, own ? own(args) : args);
    }
  }

  /**
   * A name stands for one tool: the first. The agent loop compares the tools by name before every call, so of two with one name it took one
   * for changed each time and swapped them. The front of the prompt was never the same twice, and the model read 90,000 tokens again
   * (wish_status, 54 of 57 calls of a website job, 29 Dec 2026).
   */
  private oneOfEachName(): void {
    const tools = this.tools() as PipelineTool[]; const seen = new Set<string>(); const twice: string[] = [];
    for (let i = 0; i < tools.length; i += 1) { const name = tools[i]?.name; if (!name) continue; if (seen.has(name)) { twice.push(name); tools.splice(i, 1); i -= 1; } else seen.add(name); }
    if (twice.length) this.host.note('tool_name_twice', { tools: twice.slice(0, 20) });
  }

  /** Steps 1 and 2: the arguments in the right form, or an error the model can act on. */
  private form(tool: PipelineTool, sent: unknown): unknown {
    const unreadable = takeUnreadable(sent);
    if (unreadable !== null) {
      this.host.note('tool_form_refused', { tool: tool.name, unreadable: true });
      throw new Error(`Validation failed for tool "${tool.name}":\n  - arguments: they could not be read as JSON (${unreadable})\nNothing was done. Send the call again as one complete JSON object: text in double quotes, quotes inside a text written \\", line breaks written \\n, every bracket closed. A long call is safer in smaller parts. Example: ${tool.name} ${exampleOf(tool)}`);
    }
    const { args, kinds } = normalizeArguments(tool, sent);
    if (kinds.length) this.host.note('tool_call_normalized', { tool: tool.name, kinds: [...new Set<ToolArgumentRepairKind>(kinds)] });
    if (!this.host.validate) return args;
    try { this.host.validate(tool, args); } catch (e) {
      // The library repeats everything that was sent, a whole document too; the fields and the right form are what helps.
      const why = String(e instanceof Error ? e.message : e).split('\n\nReceived arguments:')[0];
      this.host.note('tool_form_refused', { tool: tool.name });
      throw new Error(this.again(tool.name, `${why}\nNothing was done. Example: ${tool.name} ${exampleOf(tool)}`, args));
    }
    return args;
  }

  /**
   * The check of a call that the policies let through; null when it may go on. A field the tool does not know stops a call that has an
   * effect; a lookup runs, and so does a call that only carries a remark: `notes` gets the line for the result.
   */
  check(call: PipelineCall, notes: string[] = []): string | null {
    const tool = this.tools().find((t) => t.name === call.tool);
    const unknown = tool ? unknownFields(tool.name, tool.parameters, call.args) : [];
    if (unknown.length && (onlyRemarks(unknown) || !(tool?.consequential || isConsequentialTool(call.tool)))) {
      const said = unknownFieldText(unknown);
      notes.push(`"${said.field}" was not used: ${onlyRemarks(unknown) ? 'it is no field of this tool' : `it is no field here; ${said.right}`}`);
      this.host.note('tool_field_not_used', { tool: call.tool, fields: unknown.slice(0, 10).map((f) => f.path) });
    } else if (unknown.length) {
      this.host.note('tool_check_refused', { tool: call.tool, unknownFields: unknown.slice(0, 10).map((f) => f.path) });
      return this.again(call.tool, problemText(call.tool, { ...(tool?.example ? { example: tool.example } : {}), ...unknownFieldText(unknown, call.tool) }), call.args);
    }
    const problem = tool?.check?.(call.args) ?? null;
    if (problem) this.host.note('tool_check_refused', { tool: call.tool, field: problem.field ?? null });
    return problem ? this.again(call.tool, problemText(call.tool, problem), call.args) : null;
  }

  /**
   * The same refusal a second time says something new: what the call really carried (names only), and from the third time on that this
   * way does not work. A model that reads the same sentence again sends the same call again (six times on 23 December 2026).
   */
  again(toolName: string, refusal: string, args: unknown): string {
    const key = `${toolName}\n${refusal}`; const times = (this.refusals.get(key) ?? 0) + 1;
    this.refusals.set(key, times);
    if (times === 1) return refusal;
    return `${refusal}\n${times === 2 ? 'This is the second time for the same reason.' : `This is time ${times} for the same reason: sent this way it cannot work. Use another tool or a smaller call that follows the example exactly, or tell the user what is missing.`} What you sent: ${outlineOf(args)}. Change exactly the field that is named above.`;
  }

  /** The policies and the check let this call through: `execute` will run it, in this form. */
  admit(id: string, decision: Decision, changed: boolean): void { this.admitted.set(id, { call: decision.call, changed, notes: decision.notes, runs: 0 }); }
  /** What the call became, for its records and its result. */
  settled(id: string): { call: PipelineCall; notes: readonly string[] } | null { return this.admitted.get(id) ?? null; }

  /** Core's own call of a tool: the same form and check and the same stop, without the rules about what the model wants. */
  async core(toolName: string, args: Args, reason: string, options: { /** The caller's own name for this call, when it reads something about it later. */ id?: string; /** One item of a call that is counted already. */ partOfACall?: boolean } = {}): Promise<any> {
    const tool = this.tools().find((t) => t.name === toolName);
    if (!tool) return failed(`the ${toolName} tool is not available`);
    const id = options.id ?? `core_${reason}_${++this.serial}`;
    this.own.set(id, options.partOfACall === true);
    try {
      // Arguments that are right already stay the caller's own object: it may know something about them (the room for a read).
      const { args: fitted } = normalizeArguments(tool, args); const formed = isDeepStrictEqual(fitted, args) ? args : fitted as Args;
      const problem = this.check({ tool: toolName, args: formed });
      return problem ? failed(problem) : await tool.execute(id, formed);
    } finally { this.own.delete(id); }
  }

  /** Core's own call of a capability whose outcome it reads itself: the same stop, and counted like every other call. */
  async dispatch<T>(toolName: string, run: () => Promise<T>): Promise<T | { outcome: 'denied'; reason: string }> {
    const halt = this.host.halted(toolName);
    if (halt) return { outcome: 'denied', reason: halt.text };
    this.host.started(toolName);
    return run();
  }

  private async execute(tool: PipelineTool, id: string, args: Args, rest: unknown[]): Promise<any> {
    const call = this.admitted.get(id);
    if (!call && !this.own.has(id)) {
      this.host.note('tool_refused_not_admitted', { tool: tool.name });
      return failed('NOT DONE: this call did not come through the tool pipeline and was not run.');
    }
    const halt = this.host.halted(tool.name);
    if (halt) return failed(halt.text, halt.details);
    // The call itself runs in its settled form; a call the tool makes of itself (a read of several files) keeps its own arguments.
    const settled = call && call.runs === 0 && call.changed ? call.call : { tool: tool.name, args };
    if (call) call.runs += 1;
    const run = this.raw.get(settled.tool);
    if (!run) return failed(`NOT DONE: ${settled.tool} is not available.`);
    // A list of files is one step, as the model sent it: 80 papers read ten at a time are 8 steps, not 88 (23 December 2026: a turn
    // ran into its limit while it was still reading).
    if (call ? call.runs === 1 : !this.own.get(id)) this.host.started(settled.tool);
    if (this.own.has(id)) this.own.set(id, true);
    return run(id, settled.args, ...rest);
  }
}

function failed(text: string, details?: Args): { content: Array<{ type: 'text'; text: string }>; isError: true; details?: Args } {
  return { content: [{ type: 'text', text }], isError: true, ...(details ? { details } : {}) };
}
