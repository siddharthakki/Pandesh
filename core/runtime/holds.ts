/**
 * How often a rule may say no (29 December 2026). In one long job a rule about quality sent the same file back eight times, asking for something
 * another rule forbade; the model then wrote the file by a way around both. So:
 *
 *  - A rule about QUALITY (was the source read, is the table in shape, was the wanted app used) holds the same step once. The second time the step
 *    goes through, and the doubt is told in the answer.
 *  - A rule about SAFETY or the person's own word (keys and passwords, no permission, a "no" on a card, "do not touch") says no every time. From the
 *    second time on it also says that no other way is open, and that the person is to be told.
 */
export class QualityHolds {
  private readonly held = new Set<string>();
  private readonly passed = new Map<string, string>();

  /** True the first time: the step is held. Later it goes through; `doubt` ('' for none) is what the answer then says. */
  hold(rule: string, about: string, doubt = ''): boolean {
    const key = `${rule}\n${about.replace(/\\/g, '/').toLowerCase()}`;
    if (!this.held.has(key)) { this.held.add(key); return true; }
    if (doubt) this.passed.set(key, doubt);
    return false;
  }

  doubts(): string[] { return [...new Set(this.passed.values())]; }
}

/** A rule said no: not a try that failed, which may go better the next time. */
const RULE_SAID_NO = new RegExp('^(?:Refused\\b|Not written: the user|Not run: (?:the user did not approve|opening a file|printing)|NOT DONE \\((?:refused|redirected|mission refused|Plan Only|read-only)'
  + '|NOT DONE: (?:the person said|the user declined|the user asked for this in|that looks like a secret)|NOT DONE, and no approval|NOT (?:OPENED: the user|IMPORTED|EXPORTED|AUTHORIZED|RUN: only|RUN: Get-)'
  + '|NOT DONE[^\\n]{0,200}(?:credential files?|outside (?:the|every) authorized|protected))', 'i');
export const NO_OTHER_WAY = 'This was asked before in this turn and the answer stays no. Do not send it again and do not look for another way around it: no other tool, no command, no other file name. Go on with the rest of the work. At the end tell the person plainly what was not done, why, and what only they can do about it.';

export class SaidNo {
  private readonly times = new Map<string, number>();
  /** What a refusal says beyond itself when the same one comes again; '' the first time and for everything that is no refusal by a rule. */
  again(tool: string, text: string): string {
    if (!RULE_SAID_NO.test(text)) return '';
    const key = `${tool}\n${text.replace(/\s+/g, ' ').slice(0, 220)}`; const n = (this.times.get(key) ?? 0) + 1; this.times.set(key, n);
    return n > 1 ? NO_OTHER_WAY : '';
  }
}
