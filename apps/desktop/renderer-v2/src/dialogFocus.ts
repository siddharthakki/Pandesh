import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The elements Tab can reach inside `root`, in order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[hidden], [aria-hidden="true"]'));
}

export type DialogFocusOptions = {
  /** Called on Escape. It must only close or cancel: dismissing never confirms or authorizes anything. */
  onEscape?: () => void;
  /** Keep Tab and Shift+Tab inside the panel (modal dialogs). */
  trap?: boolean;
  /** Where focus goes when it opens: an element, the first focusable one, the panel itself, or nowhere (autoFocus does it). */
  initial?: RefObject<HTMLElement | null> | 'first' | 'panel' | 'none';
  /** Where focus goes back to when it closes; by default the element that had focus when it opened. */
  returnTo?: RefObject<HTMLElement | null>;
  /** false when the owner already puts focus back itself. */
  restore?: boolean;
};

/**
 * Keyboard behaviour for a popover or dialog, the pattern FolderControl uses: focus moves into it when it opens,
 * Escape closes it in the capture phase (so nothing behind it reacts as well) and focus goes back to what opened it.
 * With `trap`, Tab stays inside.
 */
export function useDialogFocus(open: boolean, panel: RefObject<HTMLElement | null>, options: DialogFocusOptions = {}) {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const box = panel.current;
    const initial = latest.current.initial ?? 'first';
    if (box && initial !== 'none' && !box.contains(document.activeElement)) {
      const target = typeof initial === 'object' ? initial.current : initial === 'first' ? focusables(box)[0] ?? null : null;
      if (target) target.focus();
      else { if (!box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1'); box.focus(); }
    }
    const onKey = (e: KeyboardEvent) => {
      const el = panel.current;
      if (!el) return;
      if (e.key === 'Escape' && latest.current.onEscape) { e.preventDefault(); e.stopPropagation(); latest.current.onEscape(); return; }
      if (e.key !== 'Tab' || !latest.current.trap) return;
      const items = focusables(el);
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const outside = !active || !el.contains(active);
      if (e.shiftKey && (outside || active === first || active === el)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (outside || active === last)) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (latest.current.restore === false) return;
      const back = latest.current.returnTo?.current ?? opener;
      // Only when focus was in the panel (now gone) or nowhere: a click on something else keeps its own focus.
      const active = document.activeElement;
      const lost = !active || active === document.body || !active.isConnected || Boolean(panel.current?.contains(active));
      if (back && back.isConnected && lost) back.focus();
    };
  }, [open]);
}
