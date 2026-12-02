import React, { useEffect, useRef, useState } from 'react';
import { api } from './bridge';

/**
 * Build 249 (owner, basic usability): a Copy button that writes through the host's standard Electron clipboard (the window
 * grants pages no clipboard permission) and says "Copied" for a moment. `getHtml` adds the formatted version, so a reply
 * pasted into a mail or a document keeps its lists, bold text, tables and links.
 */
export function CopyButton({ getText, getHtml, label = 'Copy', className = '' }: { getText: () => string; getHtml?: () => string | undefined; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      if (api.copyToClipboard) {
        const r = await api.copyToClipboard(getText(), getHtml?.());
        setState(r.copied ? 'copied' : 'failed');
      } else {
        // The phone/web view has no host bridge: the browser's own clipboard.
        await navigator.clipboard.writeText(getText());
        setState('copied');
      }
    } catch { setState('failed'); }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1500);
  };
  const text = state === 'copied' ? 'Copied' : state === 'failed' ? 'Not copied' : label;
  return (
    <button type="button" className={`copy-btn ${className}`.trim()} onClick={() => void copy()} aria-label={state === 'idle' ? label : text}>
      <span aria-live="polite">{text}</span>
    </button>
  );
}

/**
 * The formatted copy of a rendered reply: its HTML without the copy buttons, with link buttons turned back into links.
 * Built from the DOM the person sees, so the pasted formatting is the shown formatting.
 */
export function richHtmlOf(el: Element | null | undefined): string | undefined {
  if (!el) return undefined;
  const clone = el.cloneNode(true) as Element;
  clone.querySelectorAll('.copy-btn').forEach((b) => b.remove());
  clone.querySelectorAll('button.btn.link[title]').forEach((b) => {
    const a = document.createElement('a');
    a.href = b.getAttribute('title') ?? '';
    a.textContent = b.textContent;
    b.replaceWith(a);
  });
  return clone.innerHTML;
}
