import { useEffect, useRef, useState, type DependencyList, type RefObject, type UIEvent } from 'react';

/** Within this many pixels of the end counts as "at the latest". */
export const NEAR_BOTTOM_PX = 48;

export function nearBottom(scrollHeight: number, scrollTop: number, clientHeight: number, px = NEAR_BOTTOM_PX): boolean {
  return scrollHeight - scrollTop - clientHeight <= px;
}

/**
 * Phase 0 (Room #400): one rule for every chat surface (the chat, the desktop panda's panel, the Room).
 * - At the latest: new messages and streamed text keep the view at the end.
 * - Reading earlier: nothing moves; a "Jump to latest" button shows, and says "New messages" when something arrived.
 * - Switching conversation (`resetKey`) or sending (`stick`) goes to the end.
 */
export function useStickToBottom(ref: RefObject<HTMLElement | null>, changes: DependencyList, resetKey?: unknown) {
  const atBottom = useRef(true);
  const settled = useRef(false);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);

  const toEnd = () => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true; setAway(false); setFresh(false);
  };
  // Another conversation: start at its end, with nothing marked new.
  useEffect(() => { settled.current = false; toEnd(); }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (atBottom.current) { const el = ref.current; if (el) el.scrollTop = el.scrollHeight; }
    else if (settled.current) setFresh(true); // the first load is not "new"
    settled.current = true;
  }, changes); // eslint-disable-line react-hooks/exhaustive-deps

  // Only the owner's own wheel, touch, key or pointer leaves the end. Layout that shifts the view by itself (a reply's
  // markdown settling, the panel opening, scroll anchoring) must not count as "reading earlier" (found in the P0.5 run).
  const lastUser = useRef(0);
  const byUser = () => { lastUser.current = Date.now(); };
  const userRecently = () => Date.now() - lastUser.current < 600;
  const onScroll = (e: UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    const b = nearBottom(el.scrollHeight, el.scrollTop, el.clientHeight);
    if (!b && atBottom.current && !userRecently()) { el.scrollTop = el.scrollHeight; return; } // not the owner: stay at the end
    atBottom.current = b;
    setAway(!b);
    if (b) setFresh(false);
  };
  // Content that grows without a new message (images, code blocks, a card settling) keeps a following view at the end.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    const pin = () => { if (atBottom.current && !userRecently()) el.scrollTop = el.scrollHeight; };
    const ro = new ResizeObserver(pin);
    const watch = () => { ro.disconnect(); ro.observe(el); for (const c of Array.from(el.children)) ro.observe(c); };
    watch();
    const mo = new MutationObserver(() => { watch(); pin(); });
    mo.observe(el, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }); // eslint-disable-line react-hooks/exhaustive-deps
  /** Put these on the scrolling element: they tell the owner's own scrolling apart from layout. */
  const bind = { onScroll, onWheel: byUser, onTouchMove: byUser, onKeyDown: byUser, onPointerDown: byUser };
  /** The owner sent something: follow it to the end. */
  const stick = () => { atBottom.current = true; };
  /** Something else placed the view (a deep link to one message): stop following until the owner scrolls back down. */
  const hold = () => { atBottom.current = false; };
  return { bind, onScroll, away, fresh, jump: toEnd, stick, hold };
}

/** The floating button, placed as the last child inside the scrolling element (it sticks to the bottom edge). */
export function JumpToLatest({ show, fresh, onJump }: { show: boolean; fresh: boolean; onJump: () => void }) {
  if (!show) return null;
  return (
    <div className="jump-latest-wrap">
      <button type="button" className={`jump-latest${fresh ? ' fresh' : ''}`} onClick={onJump} aria-label={fresh ? 'New messages: jump to the latest' : 'Jump to the latest message'}>
        {fresh ? 'New messages' : 'Jump to latest'} <span aria-hidden="true">↓</span>
      </button>
    </div>
  );
}
