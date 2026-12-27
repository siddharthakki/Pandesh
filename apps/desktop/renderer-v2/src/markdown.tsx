import React, { useEffect, useState } from 'react';
import { api } from './bridge';
import { CopyButton } from './copyButton';
import { shortPath } from '../../../../core/shared/plainWords';

/**
 * Minimal, safe Markdown for assistant answers: paragraphs, headings, bullet
 * and numbered lists, fenced code, inline code, bold and italics. Builds React
 * elements only (no HTML injection); anything unrecognised stays plain text.
 */
/** The artifact id in an `artifact:<id>` address (Pandesh's own pictures and files), or null for any other address. */
export function artifactIdOf(href: string): string | null {
  const m = /^artifact:([A-Za-z0-9_-]{1,80})$/.exec(href.trim());
  return m ? m[1] : null;
}

const pictureCache = new Map<string, string>();
/**
 * A picture Pandesh made, written by the model as `![what it shows](artifact:<id>)`. The host verifies the file before it
 * returns the bytes; until then (or if it cannot be loaded) a button opens the file instead of showing the raw markdown.
 */
function ArtifactPicture({ id, alt }: { id: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(pictureCache.get(id) ?? null);
  useEffect(() => {
    if (pictureCache.has(id)) { setSrc(pictureCache.get(id) ?? null); return; }
    let live = true;
    api.loadArtifactPreview(id).then((p) => { if (p.artifact.kind === 'image') { pictureCache.set(id, p.dataUrl); if (live) setSrc(p.dataUrl); } }).catch(() => undefined);
    return () => { live = false; };
  }, [id]);
  const label = alt.length > 120 ? `${alt.slice(0, 117)}...` : alt;
  if (src) return <img src={src} alt={label} style={{ display: 'block', maxWidth: '100%', borderRadius: 10 }} />;
  return <button type="button" className="btn link" title={label} style={{ minHeight: 0, padding: 0, font: 'inherit' }} onClick={() => void api.openArtifactFile(id)}>Open the picture</button>;
}

const CODE: React.CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: '0.9em', padding: '1px 5px', borderRadius: 5, background: 'var(--raised)' };
/** A long path is shown by its last part; a click shows the whole of it, and another one hides it again. */
function PathName({ full, short }: { full: string; short: string }) {
  const [open, setOpen] = useState(false);
  return <button type="button" title={full} aria-expanded={open} onClick={() => setOpen(!open)} style={{ ...CODE, border: 0, color: 'inherit', cursor: 'pointer', overflowWrap: 'anywhere', textAlign: 'left' }}>{open ? full : short}</button>;
}

function inline(text: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const re = /(!?\[[^\]\n]*\]\(artifact:[A-Za-z0-9_-]{1,80}\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s)<>\]]+)/g;
  let last = 0; let m: RegExpExecArray | null; let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('`')) { const body = t.slice(1, -1); const short = shortPath(body); out.push(short ? <PathName key={`${key}-${i++}`} full={body} short={short} /> : <code key={`${key}-${i++}`} style={CODE}>{body}</code>); }
    // "**`plan.md`**": what stands inside is drawn as well, or its marks are shown.
    else if (t.startsWith('**')) { const n = i++; out.push(<strong key={`${key}-${n}`}>{inline(t.slice(2, -2), `${key}-${n}`)}</strong>); }
    else if (t.startsWith('![') || (t.startsWith('[') && /\]\(artifact:/.test(t))) {
      const am = t.match(/^(!?)\[([^\]\n]*)\]\((.+)\)$/);
      const id = am ? artifactIdOf(am[3]) : null;
      if (am && id && am[1]) out.push(<ArtifactPicture key={`${key}-${i++}`} id={id} alt={am[2]} />);
      else if (am && id) out.push(<button key={`${key}-${i++}`} type="button" className="btn link" style={{ minHeight: 0, padding: 0, font: 'inherit', overflowWrap: 'anywhere', textAlign: 'left' }} onClick={() => void api.openArtifactFile(id)}>{am[2] || 'Open the file'}</button>);
      else out.push(t);
    }
    else if (t.startsWith('[') || t.startsWith('http')) {
      const lm = t.match(/^\[([^\]]+)\]\((.+)\)$/);
      const label = lm ? lm[1] : t; const href = (lm ? lm[2] : t).replace(/[.,;:]+$/, '');
      out.push(<button key={`${key}-${i++}`} type="button" className="btn link" title={href} style={{ minHeight: 0, padding: 0, font: 'inherit', overflowWrap: 'anywhere', textAlign: 'left' }} onClick={() => void api.openExternalUrl(href)}>{label}</button>);
    }
    else out.push(<em key={`${key}-${i++}`}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Local models sometimes write arrows as LaTeX ("$\rightarrow$"), which this renderer would show raw. */
export function plainArrows(text: string): string {
  return text.replace(/\$\s*\\(?:rightarrow|to|longrightarrow)\s*\$/g, '→').replace(/\$\s*\\(?:Rightarrow|implies)\s*\$/g, '⇒');
}

const ITEM = /^(\s*)([-*]|(\d+)[.)])\s+(.*)$/;
/** Lines of a list, each with its own points below it. Before, "1. Letter / - checked / - file" was drawn as 1, 2, 3 (packaged app, 27 Dec 2026). */
function listsOf(lines: string[], key: string): React.ReactNode[] {
  const rows = lines.map((l) => { const m = ITEM.exec(l)!; return { depth: m[1]!.replace(/\t/g, '  ').length, ordered: m[3] !== undefined, n: Number(m[3] ?? 1), text: m[4]! }; });
  const out: React.ReactNode[] = []; let i = 0;
  while (i < rows.length) {
    const { depth, ordered, n } = rows[i]!; const items: React.ReactNode[] = []; const at = i;
    while (i < rows.length && rows[i]!.ordered === ordered && rows[i]!.depth <= depth + 1) {
      const row = rows[i++]!; const from = i;
      while (i < rows.length && rows[i]!.depth > Math.max(row.depth, depth) + 1) i++;
      items.push(<li key={items.length} style={{ overflowWrap: 'anywhere' }}>{inline(row.text, `${key}-${from}`)}{from < i ? listsOf(lines.slice(from, i), `${key}-${from}`) : null}</li>);
    }
    out.push(ordered ? <ol key={`${key}-${at}`} start={n === 1 ? undefined : n} style={{ margin: 0, paddingLeft: 22 }}>{items}</ol> : <ul key={`${key}-${at}`} style={{ margin: 0, paddingLeft: 22 }}>{items}</ul>);
  }
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  const lines = plainArrows(text).replace(/\r\n/g, '\n').split('\n');
  let i = 0; let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```(\S*)\s*$/);
    if (fence) {
      const body: string[] = []; i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      const code = body.join('\n');
      // Build 249: every code block has its own Copy (the code only, exactly as shown).
      blocks.push(
        <div key={k++} className="code-block">
          <CopyButton className="code-copy" label="Copy code" getText={() => code} />
          <pre style={{ margin: 0, padding: 12, paddingRight: 96, borderRadius: 10, background: 'var(--canvas)', border: '1px solid var(--line)', fontFamily: 'var(--font-mono)', fontSize: 13, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{code}</pre>
        </div>);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { blocks.push(<p key={k++} style={{ margin: 0, fontWeight: 600 }}>{inline(h[2], `h${k}`)}</p>); i++; continue; }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const own: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) own.push(lines[i++]);
      blocks.push(...listsOf(own, `li${k++}`));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = cells(line); i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push(
        <div key={k++} style={{ overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 14.5, minWidth: '60%' }}>
            <thead><tr>{head.map((c, j) => <th key={j} style={{ textAlign: 'left', padding: '6px 10px', borderBottom: '1px solid var(--line)', fontWeight: 600 }}>{inline(c, `th${k}-${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((c, j) => <td key={j} style={{ padding: '6px 10px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' }}>{inline(c, `td${k}-${ri}-${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^(#{1,4})\s+/.test(lines[i]) && !/^\s*([-*]|\d+[.)])\s+/.test(lines[i]) && !/^\s*\|.*\|\s*$/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) { para.push(lines[i++]); }
    blocks.push(<p key={k++} style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{inline(para.join('\n'), `p${k}`)}</p>);
  }
  return <div className="md-body" style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 16, lineHeight: 1.55 }}>{blocks}</div>;
}
