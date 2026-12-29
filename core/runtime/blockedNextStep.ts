/**
 * Build 305: a reply that says "the file does not exist" also says what the person can do next.
 *
 * Live acceptance "report a blocked objective" passed in about half its runs: the model always named the cause and only
 * sometimes offered a way forward, so the person was left at a dead end. When a file the turn tried to read was not found
 * and the reply offers nothing, Core adds one plain line. It is Core's own text, built from the tool results of this
 * turn; it claims nothing and changes nothing the model wrote.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

/** The reply already gives the person something to do or decide. */
const OFFERS_NEXT_STEP = /\b(?:tell me|let me know|if you|you can|you could|please (?:check|provide|share|upload|confirm)|would you like|shall i|should i|do you want|want me to|i can (?:also|instead|look|search|try)|try (?:again|another)|correct (?:path|name))\b/i;

/** Paths this turn's tools reported as not found (read_file, document_read, file_hash and the like). */
export function filesNotFound(toolResultTexts: readonly string[]): string[] {
  const found = new Set<string>();
  for (const text of toolResultTexts) {
    for (const m of String(text ?? '').matchAll(/(?:File not found|No such file(?: or directory)?|does not exist)[:\s]+"?([A-Za-z]:\\[^\r\n"]+|\/[^\r\n"]+|[\w .\\/-]+\.[A-Za-z0-9]{1,6})/g)) {
      const candidate = m[1].trim().replace(/[.,;]+$/, '');
      // A sentence, not a path: "a module that does not exist yet. Create wc.mjs" (a task record the model wrote) is not a missing file.
      if (/[.!?]\s/.test(candidate)) continue;
      found.add(candidate);
    }
  }
  return [...found];
}

/** The reply itself says a file was not there (so the turn did not recover from the failed read some other way). */
const SAYS_MISSING = /\b(?:not found|does not exist|doesn.t exist|could not find|couldn.t find|cannot find|can.t find|no such file|is missing|not there)\b/i;

/**
 * Build 306: a turn that wrote a file still gets the line. In the Build 305 live run the model wrote a note saying the file
 * does not exist and replied "I cannot fulfill your request"; skipping the line because a file was written left the person
 * at the same dead end. "Nothing was written." is said only when it is true.
 */
export function withBlockedNextStep(reply: string, toolResultTexts: readonly string[], opts: { turnWroteAFile: boolean; requestedMissing?: readonly string[] }): string {
  if (!reply || !SAYS_MISSING.test(reply) || OFFERS_NEXT_STEP.test(reply)) return reply;
  // A file the request named comes first (requestedInputsNotFound); any not-found path of this turn otherwise.
  const missing = [...(opts.requestedMissing ?? []).filter((m) => !m.endsWith('/')), ...filesNotFound(toolResultTexts)];
  if (missing.length === 0) return reply;
  const name = missing[0].split(/[\\/]/).pop() ?? missing[0];
  return `${reply.trimEnd()}\n\n**What you can do:** if \`${name}\` has another name or is in another folder, tell me which one and I will use that file.${opts.turnWroteAFile ? '' : ' Nothing was written.'}`;
}

/** Argument names that hold a path (not file content). */
const PATH_ARG = /path|file|source|dest|target|^from$|^to$/i;

/**
 * Build 306: files the REQUEST named that this turn's tools reported as not found, and that no later successful call of the
 * turn found or created (same file name). Built only from the journal: the request text and the recorded tool results.
 * "What has to be done after meeting.txt?": a word of the sentence was taken into the name ("after meeting.txt") and meeting.txt read next: not missing.
 * "Create notes.md" that first tries to read notes.md and then writes it is not a missing input.
 */
export function requestedInputsNotFound(
  requestText: string,
  calls: readonly { tool: string; status?: string; args?: unknown; result?: unknown }[],
  resultText: (result: unknown) => string,
): string[] {
  const asked = String(requestText ?? '').replace(/\\/g, '/').toLowerCase();
  const baseOf = (p: string) => (p.trim().split(/[\\/]/).pop() ?? '').toLowerCase();
  const missing = new Set<string>();
  calls.forEach((call, i) => {
    const text = resultText(call.result);
    const seen: string[] = filesNotFound([text]).map(baseOf).filter((b) => b && asked.includes(b));
    // Qwen4, Build 305 live: a folder of the requested path does not exist ("missing/" of missing/does-not-exist.txt).
    for (const m of text.matchAll(/Directory does not exist[^:\r\n]*:\s*"?([^\r\n"]+)/g)) {
      const dir = baseOf(m[1]);
      if (dir && asked.includes(`${dir}/`)) seen.push(`${dir}/`);
    }
    // ...and a name search for the requested file found nothing.
    const query = String((call.args as { query?: unknown; pattern?: unknown } | undefined)?.query ?? (call.args as { pattern?: unknown } | undefined)?.pattern ?? '');
    if (/^(?:search_files|find_files|glob_files)$/.test(call.tool) && /\.[a-z0-9]{1,6}$/i.test(query) && !/[*?]/.test(query)
      && asked.includes(baseOf(query)) && /^\s*\[\s*\]\s*$/.test(text)) seen.push(baseOf(query));
    for (const base of seen) {
      const name = base.replace(/\/$/, '');
      const foundLater = calls.slice(i + 1).some((c) => c.status === 'completed'
        && !(c.result as { isError?: boolean } | undefined)?.isError
        && !/^(?:search_files|find_files|glob_files)$/.test(c.tool)
        && Object.entries((c.args ?? {}) as Record<string, unknown>).some(([k, v]) => PATH_ARG.test(k) && typeof v === 'string' && v.length < 500
          && (baseOf(v) === name || name.endsWith(` ${baseOf(v)}`) || v.replace(/\\/g, '/').toLowerCase().split('/').includes(name))));
      if (!foundLater) missing.add(base);
    }
  });
  // "Note that dora.txt was requested but does not exist": who writes so knows it, and the overview that said exactly this was called not done.
  const saidMissing = (base: string) => new RegExp(`${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\`]?(?:\\s+(?!for\\b|that\\b|which\\b|with\\b|für\\b|das\\b|die\\b|der\\b)[\\p{L}']+){0,5}?\\s+(?:do(?:es)?(?: not|n't) exist|(?:is|was)(?: not|n't) (?:there|in|found)|(?:is|was) missing|could not be found|gibt es nicht|existiert nicht|fehlt)`, 'iu').test(asked);
  return [...missing].filter((base) => !saidMissing(base) && !guideOnly(requestText, base, calls));
}

/** Files that tell how to work in a project, by their usual names. */
const GUIDE = /^(?:work[_-]?tracker|claude|agents|gemini|contributing|conventions|guidelines|copilot-instructions|status|todo|changelog)\.md$/i;
/**
 * "First read WORK_TRACKER.md and CLAUDE.md": something to know before the work, not what the work is made of. When it is not there and the work
 * was done all the same, the work is done. A repaired and tested fault was called not done for it, and three jobs behind it did not begin (29 Dec 2026).
 */
export function guideOnly(requestText: string, name: string, calls: readonly { tool: string; status?: string; result?: unknown }[]): boolean {
  if (!GUIDE.test(name) || !calls.some((c) => c.status === 'completed' && /^(?:write_file|edit_file|run_checks)$/.test(c.tool) && !(c.result as { isError?: boolean } | undefined)?.isError)) return false;
  const named = String(requestText ?? '').split(/(?<=[.!?;:])\s|\n/).filter((s) => s.toLowerCase().includes(name.toLowerCase()));
  return named.length > 0 && named.every((s) => /\b(?:first|start|begin|before|zuerst|zunächst|erst|vorher)\b/iu.test(s) && /\b(?:read|look at|see|check|lies|lesen|schau)\b/iu.test(s) && !/\b(?:update|write|create|change|edit|summari[sz]e|add|aktualisier|schreib|ergänz)\w*/iu.test(s));
}
/** Those of them a brief names and that are not in the folder: the person is told that the work went on without them. */
export function guidesNotThere(requestText: string, folder: string | null, calls: readonly { tool: string; status?: string; result?: unknown }[]): string[] {
  if (!folder) return [];
  const names = [...new Set((String(requestText ?? '').match(/[\w-]+\.md\b/gi) ?? []))].filter((n) => GUIDE.test(n) && guideOnly(requestText, n, calls));
  return names.filter((n) => !fs.existsSync(path.join(folder, n)));
}
