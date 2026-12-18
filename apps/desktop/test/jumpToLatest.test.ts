/** @vitest-environment jsdom */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { JumpToLatest, nearBottom, useStickToBottom } from '../renderer-v2/src/stickToBottom';

const h = React.createElement;

/** A scroller of `count` messages in conversation `conv`; jsdom has no layout, so the sizes are set by hand. */
function Feed({ count, conv }: { count: number; conv: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const follow = useStickToBottom(ref, [count], conv);
  (globalThis as { follow?: typeof follow }).follow = follow;
  return h('div', { ref, 'data-testid': 'feed', ...follow.bind },
    ...Array.from({ length: count }, (_, i) => h('p', { key: i }, `m${i}`)),
    h(JumpToLatest, { show: follow.away, fresh: follow.fresh, onJump: follow.jump }));
}
const sized = (el: HTMLElement, scrollHeight: number) => {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 300 });
};
/** The owner scrolls (a wheel turn, then the scroll); `layoutShift` moves the view with no input, as layout does. */
const scrollTo = (el: HTMLElement, top: number) => { fireEvent.wheel(el); el.scrollTop = top; fireEvent.scroll(el); };
const layoutShift = (el: HTMLElement, top: number) => { el.scrollTop = top; fireEvent.scroll(el); };

afterEach(() => cleanup());

describe('Phase 0: jump to latest, the same in every chat surface', () => {
  it('counts the last few pixels as "at the latest"', () => {
    expect(nearBottom(1000, 700, 300)).toBe(true);
    expect(nearBottom(1000, 660, 300)).toBe(true);
    expect(nearBottom(1000, 600, 300)).toBe(false);
  });

  it('follows new messages at the latest; reading earlier it stays put and offers the jump, marked new when something came', () => {
    const { rerender } = render(h(Feed, { count: 5, conv: 'a' }));
    const feed = screen.getByTestId('feed');
    sized(feed, 1000);
    rerender(h(Feed, { count: 6, conv: 'a' }));
    expect(feed.scrollTop).toBe(1000); // at the latest: followed
    expect(screen.queryByRole('button')).toBeNull(); // nothing to jump to

    scrollTo(feed, 200); // the owner scrolls up to read
    expect(screen.getByRole('button').textContent).toContain('Jump to latest');
    sized(feed, 1200);
    rerender(h(Feed, { count: 7, conv: 'a' }));
    expect(feed.scrollTop).toBe(200); // no auto-scroll while reading
    expect(screen.getByRole('button').textContent).toContain('New messages');

    fireEvent.click(screen.getByRole('button'));
    expect(feed.scrollTop).toBe(1200);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('scrolling back down clears it; switching conversation starts at the end with nothing marked new', () => {
    const { rerender } = render(h(Feed, { count: 3, conv: 'a' }));
    const feed = screen.getByTestId('feed');
    sized(feed, 900);
    scrollTo(feed, 100);
    rerender(h(Feed, { count: 4, conv: 'a' }));
    expect(screen.getByRole('button').textContent).toContain('New messages');
    scrollTo(feed, 600); // back at the end by hand
    expect(screen.queryByRole('button')).toBeNull();

    scrollTo(feed, 100);
    rerender(h(Feed, { count: 9, conv: 'b' }));
    expect(feed.scrollTop).toBe(900);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a view moved by layout alone (no wheel, touch, key or pointer) stays at the end and shows no button', () => {
    const { rerender } = render(h(Feed, { count: 3, conv: 'a' }));
    const feed = screen.getByTestId('feed');
    sized(feed, 1430);
    rerender(h(Feed, { count: 4, conv: 'a' }));
    layoutShift(feed, 842); // P0.5 run: the panel opened and the reply settled, 130 px above the end
    expect(feed.scrollTop).toBe(1430);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('sending follows the message to the end even when the owner had scrolled up', () => {
    const { rerender } = render(h(Feed, { count: 3, conv: 'a' }));
    const feed = screen.getByTestId('feed');
    sized(feed, 900);
    scrollTo(feed, 100);
    act(() => (globalThis as unknown as { follow: { stick: () => void } }).follow.stick());
    rerender(h(Feed, { count: 4, conv: 'a' }));
    expect(feed.scrollTop).toBe(900);
  });

  it('the chat (also the desktop panda panel) and the Room both use it; the chat no longer always scrolls down', () => {
    const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', p), 'utf8');
    for (const f of ['Chat.tsx', 'Room.tsx']) {
      expect(src(f)).toContain('useStickToBottom(');
      expect(src(f)).toContain('{...follow.bind}');
      expect(src(f)).toContain('<JumpToLatest show={follow.away} fresh={follow.fresh} onJump={follow.jump} />');
    }
    expect(src('Chat.tsx')).not.toMatch(/if \(el\) el\.scrollTop = el\.scrollHeight; \}, \[messages\.length/);
    expect(src('companion/CompanionApp.tsx')).toContain('<Chat ');
  });
});

describe('Jump to latest is styled (owner 2026-12-18: a blank pale pill in the Room)', () => {
  it('has one rule set with its own solid colours and a natural height, so no surface theme can hide it', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'v2', 'app.css'), 'utf8');
    expect(css.match(/^\.jump-latest \{/gm)).toHaveLength(1);
    expect(css.match(/^\.jump-latest-wrap \{/gm)).toHaveLength(1);
    const rule = css.slice(css.indexOf('.jump-latest {'), css.indexOf('}', css.indexOf('.jump-latest {')));
    expect(rule).toMatch(/align-self: flex-start;/);
    expect(rule).toMatch(/background: #12302D;/);
    expect(rule).not.toMatch(/var\(--raised\)/);
    expect(css).toMatch(/\.jump-latest-wrap \{[^}]*position: sticky;[^}]*align-items: flex-start;/);
  });
});
