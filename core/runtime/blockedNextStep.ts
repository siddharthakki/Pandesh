/**
 * Build 305: a reply that says "the file does not exist" also says what the person can do next.
 *
 * Live acceptance "report a blocked objective" passed in about half its runs: the model always named the cause and only
 * sometimes offered a way forward, so the person was left at a dead end. When a file the turn tried to read was not found
 * and the reply offers nothing, Core adds one plain line. It is Core's own text, built from the tool results of this
 * turn; it claims nothing and changes nothing the model wrote.
 */

/** The reply already gives the person something to do or decide. */
const OFFERS_NEXT_STEP = /\b(?:tell me|let me know|if you|you can|you could|please (?:check|provide|share|upload|confirm)|would you like|shall i|should i|do you want|want me to|i can (?:also|instead|look|search|try)|try (?:again|another)|correct (?:path|name))\b/i;

/** Paths this turn's tools reported as not found (read_file, document_read, file_hash and the like). */
export function filesNotFound(toolResultTexts: readonly string[]): string[] {
  const found = new Set<string>();
  for (const text of toolResultTexts) {
    for (const m of String(text ?? '').matchAll(/(?:File not found|No such file(?: or directory)?|does not exist)[:\s]+"?([A-Za-z]:\\[^\r\n"]+|\/[^\r\n"]+|[\w .\\/-]+\.[A-Za-z0-9]{1,6})/g)) {
      found.add(m[1].trim().replace(/[.,;]+$/, ''));
    }
  }
  return [...found];
}

/** The reply itself says a file was not there (so the turn did not recover from the failed read some other way). */
const SAYS_MISSING = /\b(?:not found|does not exist|doesn.t exist|could not find|couldn.t find|cannot find|can.t find|no such file|is missing|not there)\b/i;

export function withBlockedNextStep(reply: string, toolResultTexts: readonly string[], opts: { turnWroteAFile: boolean }): string {
  if (!reply || opts.turnWroteAFile || !SAYS_MISSING.test(reply) || OFFERS_NEXT_STEP.test(reply)) return reply;
  const missing = filesNotFound(toolResultTexts);
  if (missing.length === 0) return reply;
  const name = missing[0].split(/[\\/]/).pop() ?? missing[0];
  return `${reply.trimEnd()}\n\n**What you can do:** if \`${name}\` has another name or is in another folder, tell me which one and I will use that file. Nothing was written.`;
}
