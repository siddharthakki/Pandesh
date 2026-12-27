/**
 * What a person reads instead of the names machines use: "Qwen4 35B" for a model address, "plan.md" for a long path. One place for the desktop, the
 * phone page and what Core writes itself.
 */
/** "llama-swap#strata-qwen4-35b-a3b-iq3xxs" -> "Qwen4 35B". */
export function shortModelName(ref: string): string {
  const name = ref.split('#').pop()!.split('/').pop()!.replace(/^(?:strata|llamacpp(?:-gpu)?|localai|ninfer|tqllm|ollama)-/i, '');
  const size = /(?:^|[-:_])(\d+(?:\.\d+)?)b(?=$|[-:_])/i.exec(name);
  if (!size) return name.length > 28 ? `${name.slice(0, 27)}…` : name;
  const family = name.slice(0, size.index).split(':')[0].replace(/[-_]+/g, ' ').trim();
  return `${family.replace(/\b[a-z]/g, (c) => c.toUpperCase())} ${size[1]}B`.trim();
}

/** The last part of a whole Windows path that lies at least two folders deep; null for anything else, and for a path with a command around it. */
export function shortPath(text: string): string | null {
  const t = text.trim(); if (!/^(?:[A-Za-z]:|\\\\[^\\/:*?"<>|]+)[\\/](?:[^\\/:*?"<>|\n]+[\\/]){2,}[^\\/:*?"<>|\n]*$/.test(t)) return null;
  const parts = t.split(/[\\/]/).filter(Boolean); const last = parts[parts.length - 1]!; return /[\\/]$/.test(t) ? `${last}\\` : last;
}
