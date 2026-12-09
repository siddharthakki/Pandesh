/**
 * Build 311: a conversation's system prompt only GROWS, at the end.
 *
 * Ollama reuses the cached start of the previous prompt. The cache stops at the first changed character, and the system
 * prompt comes before the tools and the messages, so a rule block that appears or disappears in the middle (because this
 * turn offered other tools than the last) re-reads everything after it. Build 310 emitted a rule only for the tools
 * offered, which halved the prompt but let it change between a chat turn and a file turn.
 *
 * The prompt is a list of keyed blocks in a fixed canonical order. For one conversation:
 *   - a block that was emitted once stays, at its place, on every later turn (a rule for a tool that is no longer offered is
 *     harmless: the tool list is the authority on what can be called);
 *   - a block that has not been emitted before is appended after the existing ones, in canonical order;
 *   - a block whose text changed (the chosen folder, the model line) is replaced in place: that turn pays a cache miss from
 *     that block on, which is the honest cost of the prompt really being different.
 *
 * In memory only: after a restart the first turn builds its blocks afresh (one cache miss). Bounded to 200 conversations.
 */

export interface PromptBlock { key: string; text: string }

interface Remembered { order: string[]; text: Map<string, string> }

const remembered = new Map<string, Remembered>();
const MAX_CONVERSATIONS = 200;

/** What a turn's prompt did to the conversation's remembered prompt. */
export interface StablePromptResult {
  text: string;
  /** Blocks added at the end this turn. */
  appended: string[];
  /** Blocks kept from earlier turns although this turn did not ask for them. */
  retained: string[];
  /** Blocks whose text changed (a cache miss from the first of them). */
  changed: string[];
}

const join = (texts: string[]): string => texts.map((t) => t.trim()).filter(Boolean).join('\n\n');

/**
 * Sections that state a current FACT (the head with where the model runs, the active model, the chosen folder, the folder's
 * notes). A new version replaces the old one in place: keeping a stale copy would contradict the new one. Every other
 * paragraph is a rule, keyed by its own text: a new or longer version is appended and the earlier one stays (a superset of
 * rules for tools the conversation has had is harmless; the tool list is the authority on what can be called).
 */
const IN_PLACE_PREFIXES: ReadonlyArray<[RegExp, string]> = [
  [/^You are Pandesh\b/, 'head'],
  [/^MODEL:/, 'model'],
  [/^WORKSPACE & CONTEXT INTEGRITY\b/, 'workspace'],
  [/^PROJECT NOTES\b/, 'project-notes'],
  [/^WHAT PANDESH CAN DO RIGHT NOW\b/, 'capability-brief'],
];

/** Splits an assembled system prompt into blocks at blank lines; a """-quoted region stays in one block. */
export function promptBlocksFromText(text: string): PromptBlock[] {
  const paragraphs: string[] = [];
  let open = '';
  for (const part of text.split(/\n{2,}/)) {
    open = open ? `${open}\n\n${part}` : part;
    if (((open.match(/"""/g) ?? []).length % 2) === 0) { paragraphs.push(open); open = ''; }
  }
  if (open) paragraphs.push(open);
  const blocks: PromptBlock[] = [];
  for (const raw of paragraphs) {
    const p = raw.trim();
    if (!p) continue;
    const fact = IN_PLACE_PREFIXES.find(([re]) => re.test(p));
    blocks.push({ key: fact ? `fact:${fact[1]}` : `rule:${p}`, text: p });
  }
  return blocks;
}

/** Stale text kept past this many characters: the prompt is rebuilt from this turn's blocks (one cache miss). */
export const MAX_RETAINED_CHARS = 6_000;

/** The system prompt for a turn. `conversationId` null (or `remember` false) builds the prompt without memory. */
export function stableSystemPrompt(conversationId: string | null | undefined, candidates: readonly PromptBlock[], remember = true): StablePromptResult & { reset: boolean } {
  const result = stableSystemPromptOnce(conversationId, candidates, remember);
  const retainedChars = result.retained.reduce((n, key) => n + (remembered.get(conversationId ?? '')?.text.get(key)?.length ?? 0), 0);
  if (conversationId && remember && retainedChars > MAX_RETAINED_CHARS) {
    remembered.delete(conversationId);
    return { ...stableSystemPromptOnce(conversationId, candidates, remember), reset: true };
  }
  return { ...result, reset: false };
}

function stableSystemPromptOnce(conversationId: string | null | undefined, candidates: readonly PromptBlock[], remember: boolean): StablePromptResult {
  const wanted = new Map<string, string>();
  for (const block of candidates) {
    if (block.text.trim() && !wanted.has(block.key)) wanted.set(block.key, block.text);
  }
  if (!conversationId || !remember) {
    return { text: join([...wanted.values()]), appended: [...wanted.keys()], retained: [], changed: [] };
  }
  let memory = remembered.get(conversationId);
  const appended: string[] = [];
  const changed: string[] = [];
  const retained: string[] = [];
  if (!memory) {
    memory = { order: [], text: new Map() };
  } else {
    remembered.delete(conversationId); // re-inserted below: most recent last
  }
  for (const [key, text] of wanted) {
    const before = memory.text.get(key);
    if (before === undefined) { memory.order.push(key); appended.push(key); }
    else if (before !== text.trim()) changed.push(key);
    memory.text.set(key, text.trim());
  }
  for (const key of memory.order) if (!wanted.has(key)) retained.push(key);
  remembered.set(conversationId, memory);
  while (remembered.size > MAX_CONVERSATIONS) { const oldest = remembered.keys().next().value; if (oldest === undefined) break; remembered.delete(oldest); }
  return { text: join(memory.order.map((key) => memory!.text.get(key) ?? '')), appended, retained, changed };
}

/** True when this conversation already has a remembered prompt (a full prompt was built for it earlier). */
export function hasRememberedPrompt(conversationId: string | null | undefined): boolean {
  return Boolean(conversationId && remembered.has(conversationId));
}

/** Tests only. */
export function forgetPromptMemory(conversationId?: string): void {
  if (conversationId) remembered.delete(conversationId); else remembered.clear();
}
