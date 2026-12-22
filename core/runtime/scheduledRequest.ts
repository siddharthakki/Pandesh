/**
 * The message of a scheduled run, and the person's own words in it.
 *
 * The scheduler wraps an instruction in guidance for the model ("... so attempt the write again ... for a file: write_file ...").
 * The model needs that text; every rule that judges what the PERSON asked for must not read it. Measured on 2026-12-22 over three
 * weeks: 23 of 71 scheduled runs failed. A plain "daily briefing" was offered 104-113 tools and expected to write a file, because
 * the wrapper names files, commands, schedules and memory.
 */
const HEAD = '[Scheduled task';
const END = 'then report what it returned. ';

/** A title is free text: one that holds the end marker would move the place where the person's words begin. */
const safeTitle = (title: string) => title.split(END.trim()).join('');

export function scheduledRunMessage(o: { instruction: string; title: string | null; late: boolean; retry: boolean }): string {
  return `${HEAD}${o.title === null ? '' : ` "${safeTitle(o.title)}"`}${o.late ? ', running late because KarkeDikha was not running at the scheduled time' : ''}]${o.retry ? ' YOUR PREVIOUS ANSWER CALLED NO TOOL, SO NOTHING WAS DONE. Call the tool now.' : ''} This is the scheduled run itself, not a request to set up a schedule. Earlier runs in this conversation that were declined, blocked or failed do not apply to this one: every run is a new request, and the owner's current permission is decided by Core, not by that history, so attempt the write again: carry out the task now with your tools, every time, even if the result looks the same as last time: do not answer from memory. Call the tool that does the work (for a file: write_file with the exact required text; an UNCHANGED answer means it is already right, which is success), ${END}${o.instruction}`;
}

/**
 * What the person asked for: the instruction of a scheduled run, or the message as it is. `fromScheduler` comes from the request's
 * recorded origin (its client id), never from the text: a chat message that only looks like a scheduled run stays whole.
 */
export function personsRequest(message: string, fromScheduler: boolean): string {
  if (!fromScheduler || !message.startsWith(HEAD)) return message;
  const at = message.indexOf(END);
  return at < 0 ? message : message.slice(at + END.length);
}
