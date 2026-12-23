/**
 * The Design workshop's document: one self-contained HTML page (inline CSS, optional inline script, data: images).
 *
 * The page is untrusted content. It is never opened in a Pandesh window with Pandesh's privileges: the window shows
 * it in a sandboxed frame served from its own `pandesh-preview:` origin with a policy that allows no network, no
 * forms, no navigation and no access to the window (apps/desktop/src/host/designPreview.ts). Here: size limits, the
 * edits a model or a person can make, and a line diff for comparing versions. Pure TypeScript.
 */

import { findIgnoringTagSpaces } from '../tagSpaces';
import { closeQuotes, openQuote } from './htmlQuotes';

export const MAX_DESIGN_BYTES = 300 * 1024;

export interface DesignCheck { ok: boolean; errors: string[]; warnings: string[] }

const DEAD_FORM = 'what people enter goes nowhere: the page has fields to fill in but no script that does something with them';
const sendsElsewhere = (html: string): boolean => /<form\b[^>]*\baction\s*=\s*["']?(?:https?:|mailto:|\/|[\w-]+(?:\/|\.\w))/i.test(html);
/**
 * Fields to fill in, and nothing that takes what was entered: no script and no handler but "return false". The party page of
 * 2026-12-23 had "Send RSVP", a guest list of made-up names, and a button that did nothing.
 */
export function deadForm(html: string): boolean {
  const page = html.replace(/<!--[\s\S]*?-->/g, '');
  if (!/<(?:textarea|select)\b|<input\b(?![^>]*\btype\s*=\s*["']?(?:hidden|submit|button|reset|image)\b)/i.test(page) || sendsElsewhere(page)) return false;
  // A data block (JSON-LD) is no program.
  const programs = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].some((m) => /\bsrc\s*=/i.test(m[1]) || (m[2].trim().length > 0 && !/type\s*=\s*["']?application\/(?:ld\+)?json/i.test(m[1])));
  const handlers = [...page.matchAll(/\son[a-z]+\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].some((m) => (m[1] ?? m[2] ?? '').replace(/return\s+(?:false|true)|(?:event|e)\.preventDefault\(\)|[;\s]/g, '').length > 0);
  return !programs && !handlers;
}

/** What a page needs to be shown, and what will not work in the offline preview (said up front, not discovered). */
export function checkDesignHtml(html: unknown): DesignCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (typeof html !== 'string' || !html.trim()) return { ok: false, errors: ['the page is empty'], warnings };
  const bytes = new TextEncoder().encode(html).length;
  if (bytes > MAX_DESIGN_BYTES) errors.push(`the page is ${Math.round(bytes / 1024)} KB; the limit is ${MAX_DESIGN_BYTES / 1024} KB`);
  if (!/<(?:html|body|main|section|div|h1|h2|p|header|button)\b/i.test(html)) errors.push('this does not look like an HTML page (no html, body or content elements)');
  const open = openQuote(html);
  if (open) errors.push(`the ${open.attribute} attribute of <${open.tag}> has no closing quote (${html.slice(open.from, open.from + 50).split('\n')[0]}), so a browser takes what follows, styles included, for its value`);
  const external = [...html.matchAll(/(?:src|href)\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi)].map((m) => m[1]).filter((u) => !/^https?:\/\/(?:#|$)/.test(u));
  if (/@import\s+url\(\s*["']?https?:/i.test(html) || /url\(\s*["']?https?:/i.test(html)) warnings.push('the CSS loads something from another address; the preview is offline, so it will not appear');
  const loads = external.filter((u) => /\.(?:css|js|png|jpe?g|gif|svg|webp|woff2?|ttf)(?:[?#]|$)/i.test(u) || /fonts\.googleapis|cdn/i.test(u));
  if (loads.length) warnings.push(`${loads.length} resource(s) come from other addresses (${loads.slice(0, 2).join(', ')}${loads.length > 2 ? ', …' : ''}); the preview is offline, so they will not load`);
  if (sendsElsewhere(html)) warnings.push('the form sends to another address; the preview is offline, so nothing arrives there');
  else if (deadForm(html)) warnings.push(DEAD_FORM);
  return { ok: errors.length === 0, errors, warnings };
}

export interface DesignChange { find: string; replace: string }

/**
 * Applies exact find/replace edits (each `find` must occur exactly once, so an edit can never land in the wrong
 * place) or replaces the whole page. Returns what changed in plain words.
 */
export function applyDesignEdits(html: string, change: { replacements?: unknown; html?: unknown }): { ok: true; html: string; summary: string } | { ok: false; errors: string[] } {
  if (typeof change.html === 'string' && change.html.trim()) {
    const page = closeQuotes(change.html) ?? change.html;
    const check = checkDesignHtml(page);
    if (!check.ok) return { ok: false, errors: check.errors };
    if (page === html) return { ok: false, errors: ['the new page is identical to the current one'] };
    return { ok: true, html: page, summary: 'the whole page was rewritten' };
  }
  if (!Array.isArray(change.replacements) || change.replacements.length === 0) return { ok: false, errors: ['give replacements: [{ find, replace }] or a whole new html'] };
  if (change.replacements.length > 30) return { ok: false, errors: ['at most 30 replacements at once'] };
  let next = html;
  const done: string[] = [];
  for (const [i, raw] of change.replacements.entries()) {
    const r = raw as Partial<DesignChange>;
    if (typeof r?.find !== 'string' || !r.find || typeof r.replace !== 'string') return { ok: false, errors: [`replacement ${i + 1} needs find and replace text`] };
    let count = next.split(r.find).length - 1;
    // "</footer >" for "</footer>": the same place, when there is only one.
    const near = count === 0 ? findIgnoringTagSpaces(next, r.find, r.replace) : [];
    if (near.length === 1) {
      next = next.slice(0, near[0].start) + near[0].text + next.slice(near[0].end);
      done.push(`"${r.find.slice(0, 40)}" → "${r.replace.slice(0, 40)}"`);
      continue;
    }
    if (near.length > 1) count = near.length;
    if (count === 0) return { ok: false, errors: [`replacement ${i + 1}: "${r.find.slice(0, 60)}" is not in the page; quote the current text exactly (workshop_status shows it)`] };
    if (count > 1) return { ok: false, errors: [`replacement ${i + 1}: "${r.find.slice(0, 60)}" appears ${count} times; include more of the surrounding text so it is unique`] };
    next = next.replace(r.find, () => r.replace!);
    done.push(`"${r.find.slice(0, 40)}" → "${r.replace.slice(0, 40)}"`);
  }
  next = closeQuotes(next) ?? next;
  const check = checkDesignHtml(next);
  if (!check.ok) return { ok: false, errors: check.errors };
  if (next === html) return { ok: false, errors: ['the replacements changed nothing'] };
  return { ok: true, html: next, summary: done.join('; ') };
}

export interface DiffLine { kind: ' ' | '+' | '-'; text: string; oldLine?: number; newLine?: number }

/** A line diff (longest common subsequence), trimmed to the changed regions with a little context. */
export function lineDiff(before: string, after: string, context = 2): DiffLine[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  if (a.length * b.length > 4_000_000) return [{ kind: '-', text: `(${a.length} lines)` }, { kind: '+', text: `(${b.length} lines; too large to compare line by line)` }];
  const dp: Uint32Array[] = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const all: DiffLine[] = [];
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { all.push({ kind: ' ', text: a[i], oldLine: i + 1, newLine: j + 1 }); i += 1; j += 1; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { all.push({ kind: '-', text: a[i], oldLine: i + 1 }); i += 1; }
    else { all.push({ kind: '+', text: b[j], newLine: j + 1 }); j += 1; }
  }
  while (i < a.length) { all.push({ kind: '-', text: a[i], oldLine: i + 1 }); i += 1; }
  while (j < b.length) { all.push({ kind: '+', text: b[j], newLine: j + 1 }); j += 1; }
  const keep = new Set<number>();
  all.forEach((l, k) => { if (l.kind !== ' ') for (let d = -context; d <= context; d += 1) keep.add(k + d); });
  return all.filter((_, k) => keep.has(k));
}

/** The page's title, or its first heading. */
export function designTitle(html: string): string {
  const t = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(html)?.[1] ?? /<h1[^>]*>([\s\S]{1,200}?)<\/h1>/i.exec(html)?.[1] ?? '';
  return t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled page';
}
