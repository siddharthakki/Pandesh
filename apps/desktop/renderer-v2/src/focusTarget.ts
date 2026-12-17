import { useEffect } from 'react';

/** A request to show one item on a page: its `data-focus-key`, and `n` so the same item can be asked for twice. */
export interface FocusRequest { key: string; n: number }

/** Requests already handled: a page opened again later (it remounts) must not jump back to an old item. */
const handled = new Set<number>();

/**
 * Room #395: once the page has its data, scroll the item marked `data-focus-key` into view and highlight it for a moment.
 * When it is not there (it finished, was removed, or is older than what the page shows) `onMissing` says so; the page
 * stays on its list. Each request is handled once, even across remounts.
 */
export function useFocusTarget(focus: FocusRequest | null | undefined, ready: boolean, onMissing: () => void): void {
  useEffect(() => {
    if (!focus || !ready || handled.has(focus.n)) return;
    handled.add(focus.n);
    const el = Array.from(document.querySelectorAll<HTMLElement>('[data-focus-key]')).find((x) => x.dataset.focusKey === focus.key);
    if (!el) { onMissing(); return; }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('is-focused');
    setTimeout(() => el.classList.remove('is-focused'), 2600); // not tied to a render: the page keeps polling meanwhile
  }); // eslint-disable-line react-hooks/exhaustive-deps
}
