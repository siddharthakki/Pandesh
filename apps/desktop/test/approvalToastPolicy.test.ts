import { describe, it, expect, vi } from 'vitest';
import { ownerIsLookingAtWindow, shouldSkipToast } from '../src/host/approvalToastPolicy';
import { DesktopSession } from '../src/host/desktopSession';

describe('approval toast policy', () => {
  it('only a visible, un-minimised, focused window counts as looking', () => {
    expect(ownerIsLookingAtWindow({ visible: true, minimized: false, focused: true })).toBe(true);
    for (const w of [
      { visible: false, minimized: false, focused: false }, // hidden in the tray
      { visible: true, minimized: true, focused: false },
      { visible: true, minimized: true, focused: true },
      { visible: true, minimized: false, focused: false }, // another app in front
      { visible: false, minimized: false, focused: true },
    ]) expect(ownerIsLookingAtWindow(w)).toBe(false);
  });

  it('holds back only approval_needed, and only while the window is attended', () => {
    expect(shouldSkipToast('approval_needed', true)).toBe(true);
    expect(shouldSkipToast('approval_needed', false)).toBe(false);
    for (const kind of ['task_completed', 'task_blocked', 'task_failed', 'test', 'routine_report']) expect(shouldSkipToast(kind, true)).toBe(false);
  });
});

function sessionWith(attended: boolean, deliverable: Array<{ id: string; kind: string; title: string; body: string }>) {
  const reports: Array<{ id: string; body: Record<string, unknown> }> = [];
  const client = {
    registerNotificationChannel: vi.fn(async () => ({})),
    getNotifications: vi.fn(async () => ({ deliverable })),
    reportNotificationDelivery: vi.fn(async (id: string, body: Record<string, unknown>) => { reports.push({ id, body }); return {}; }),
  };
  const deliverNotification = vi.fn(async () => ({ ok: true, via: 'windows_toast' }));
  const session = new DesktopSession({ productRoot: process.cwd(), deliverNotification, windowAttended: () => attended } as never);
  (session as unknown as { client: unknown }).client = client;
  return { session, reports, deliverNotification };
}

describe('drain with the window in front or not', () => {
  const items = [{ id: 'a', kind: 'approval_needed', title: 'T', body: 'b' }, { id: 'c', kind: 'task_completed', title: 'T2', body: 'b2' }];

  it('window in front: the approval toast is reported skipped (not failed) and not shown; other kinds still toast', async () => {
    const { session, reports, deliverNotification } = sessionWith(true, items);
    expect(await session.drainNotifications()).toEqual({ delivered: 1, failed: 0 });
    expect(deliverNotification).toHaveBeenCalledTimes(1);
    expect(deliverNotification.mock.calls[0][0]).toMatchObject({ id: 'c' });
    expect(reports[0]).toMatchObject({ id: 'a', body: { status: 'skipped', via: 'window_focused' } });
    expect(reports[1]).toEqual({ id: 'c', body: { status: 'delivered', via: 'windows_toast' } });
  });

  it('window hidden, minimised or unfocused: both toast', async () => {
    const { session, reports, deliverNotification } = sessionWith(false, items);
    expect(await session.drainNotifications()).toEqual({ delivered: 2, failed: 0 });
    expect(deliverNotification).toHaveBeenCalledTimes(2);
    expect(reports.map((r) => r.body.status)).toEqual(['delivered', 'delivered']);
  });
});
