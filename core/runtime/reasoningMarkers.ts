/**
 * Removes a model's raw reasoning/channel markers from text before it is streamed or stored.
 *
 * Some local models write their hidden reasoning inline: `<|channel>thought ... <channel|>` (Gemma family) or
 * `<think> ... </think>`. Both the block and the markers are dropped; the remaining answer is kept. The filter is
 * stateful so a marker split across streamed chunks is still caught, and text that merely looks like the start of
 * a marker is held back until the next chunk decides.
 */

// Build 321: Gemma served by Google's API writes `<thought> ... </thought>` (live acceptance 2026-12-11: the whole
// reasoning ended up in the reply of L07/L10/L22).
const HIDDEN_STARTS = ['<think>', '<thinking>', '<thought>'];
const HIDDEN_ENDS = ['<channel|>', '</think>', '</thinking>', '</thought>'];
/** Markers removed on their own, without hiding anything after them. */
const STRAY = ['<|channel>', '<channel|>', '<|turn>', '<turn|>', '<|think|>', '</think>', '</thinking>', '</thought>'];
const CHANNEL_OPEN = '<|channel>';
const THOUGHT = 'thought';
const ALL_MARKERS = [...HIDDEN_STARTS, ...STRAY];
const LONGEST = Math.max(...ALL_MARKERS.map((m) => m.length)) + THOUGHT.length;

function earliest(text: string, markers: string[]): { index: number; marker: string } | null {
  let best: { index: number; marker: string } | null = null;
  for (const marker of markers) {
    const index = text.indexOf(marker);
    if (index >= 0 && (!best || index < best.index || (index === best.index && marker.length > best.marker.length))) best = { index, marker };
  }
  return best;
}

/** Length of the longest suffix of `text` that is a proper prefix of a marker (and so might still complete). */
function pendingTail(text: string): number {
  const max = Math.min(text.length, LONGEST);
  for (let n = max; n > 0; n -= 1) {
    const tail = text.slice(text.length - n);
    if (ALL_MARKERS.some((m) => m.length > n && m.startsWith(tail))) return n;
  }
  return 0;
}

export interface ReasoningFilter {
  push(delta: string): string;
  flush(): string;
}

/**
 * Some runtimes drop the opening `<|channel>` token but keep the rest, so a reply starts with "thought", a newline, the reasoning, then `<channel|>`.
 * Only a reply that begins exactly that way is treated as reasoning, and only once the closing marker is seen.
 */
const LEAD = 'thought\n';

/**
 * Gemma opens a reasoning channel (<|channel>thought ... <channel|>) even when it has nothing to reason about, and the server drops both marker tokens:
 * only the channel's name is left, as the first line of the answer ("thought\nI have started ...", live 2026-12-23). This sits where the server's text
 * comes in, and acts for those models only. A reply with the closing marker passes unchanged (the filter below drops its reasoning). Without one, the
 * name goes only when an answer follows that starts like one: a word list or a verse that goes on in small letters is text.
 */
export function createEmptyChannelFilter(model: string): { push(delta: string): string; end(acts: boolean): string } {
  let open = /gemma/i.test(model); let held = '';
  const release = () => { const text = held; held = ''; open = false; return text; };
  return {
    push(delta) {
      if (!open) return delta;
      held += delta;
      return (held.length < LEAD.length ? LEAD.startsWith(held) : held.startsWith(LEAD)) && !held.includes('<channel|>') ? '' : release();
    },
    /** `acts`: a tool call follows, so the bare name is all the text there is. */
    end(acts) {
      const text = release();
      if (!text.startsWith(LEAD)) return text;
      const rest = text.slice(LEAD.length).replace(/^\n+/, '');
      return (rest ? !/^\p{Ll}/u.test(rest) : acts) ? rest : text;
    },
  };
}

export function createReasoningFilter(): ReasoningFilter {
  let buffer = '';
  let hidden = false;
  let lead: 'unknown' | 'holding' | 'done' = 'unknown';
  const drain = (final: boolean): string => {
    if (lead === 'unknown') {
      if (buffer.length < LEAD.length && LEAD.startsWith(buffer) && !final) return '';
      lead = buffer.startsWith(LEAD) ? 'holding' : 'done';
    }
    if (lead === 'holding') {
      const end = buffer.indexOf('<channel|>');
      if (end < 0) {
        if (!final) return '';
        lead = 'done';
      } else {
        buffer = buffer.slice(end + '<channel|>'.length);
        lead = 'done';
      }
    }
    let out = '';
    for (;;) {
      if (hidden) {
        const end = earliest(buffer, HIDDEN_ENDS);
        if (end) { buffer = buffer.slice(end.index + end.marker.length); hidden = false; continue; }
        buffer = final ? '' : buffer.slice(Math.max(0, buffer.length - LONGEST));
        return out;
      }
      const start = earliest(buffer, [...HIDDEN_STARTS, ...STRAY]);
      if (!start) {
        const hold = final ? 0 : pendingTail(buffer);
        out += buffer.slice(0, buffer.length - hold);
        buffer = buffer.slice(buffer.length - hold);
        return out;
      }
      out += buffer.slice(0, start.index);
      const after = buffer.slice(start.index + start.marker.length);
      if (start.marker === CHANNEL_OPEN) {
        // `<|channel>thought` opens a hidden block; any other channel name is only stripped.
        if (!final && after.length < THOUGHT.length && THOUGHT.startsWith(after)) { buffer = buffer.slice(start.index); return out; }
        buffer = after;
        if (after.startsWith(THOUGHT)) { buffer = after.slice(THOUGHT.length); hidden = true; }
        continue;
      }
      buffer = after;
      if (HIDDEN_STARTS.includes(start.marker)) hidden = true;
    }
  };
  return {
    push(delta: string): string { buffer += delta; return drain(false); },
    flush(): string { const rest = drain(true); buffer = ''; hidden = false; lead = 'unknown'; return rest; },
  };
}

/** One-shot form for text that is already complete. */
export function stripReasoningMarkers(text: string): string {
  const filter = createReasoningFilter();
  return filter.push(text) + filter.flush();
}
