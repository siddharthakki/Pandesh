import { describe, expect, it } from 'vitest';
import { buildOpenInMyBrowserUrl } from '../runtime/openInMyBrowser';

const accounts = ['owner@gmail.com', 'work@example.com'];

describe('buildOpenInMyBrowserUrl', () => {
  it('builds a gmail link for the chosen account', () => {
    const r = buildOpenInMyBrowserUrl({ kind: 'gmail', account: 'work@example.com', messageId: '18c3f2a9b7d4e5f6' }, accounts);
    expect(r).toMatchObject({ ok: true, url: 'https://mail.google.com/mail/u/work%40example.com/#all/18c3f2a9b7d4e5f6' });
  });
  it('sets authuser on drive and calendar links', () => {
    const d = buildOpenInMyBrowserUrl({ kind: 'drive', account: 'owner@gmail.com', url: 'https://docs.google.com/document/d/abc123/edit' }, accounts);
    expect(d.ok && new URL(d.url).searchParams.get('authuser')).toBe('owner@gmail.com');
    const c = buildOpenInMyBrowserUrl({ kind: 'calendar', account: 'owner@gmail.com', url: 'https://calendar.google.com/calendar/event?eid=xyz' }, accounts);
    expect(c.ok && new URL(c.url).searchParams.get('authuser')).toBe('owner@gmail.com');
    expect(c.ok && new URL(c.url).searchParams.get('eid')).toBe('xyz');
  });
  it('replaces an existing authuser', () => {
    const d = buildOpenInMyBrowserUrl({ kind: 'drive', account: 'owner@gmail.com', url: 'https://drive.google.com/file/d/1/view?authuser=3' }, accounts);
    expect(d.ok && new URL(d.url).searchParams.getAll('authuser')).toEqual(['owner@gmail.com']);
  });
  it('rejects hosts outside the allow-list and non-https', () => {
    for (const url of ['https://evil.example.com/x', 'http://docs.google.com/x', 'https://docs.google.com.evil.com/x', 'file:///C:/x', 'javascript:alert(1)']) {
      expect(buildOpenInMyBrowserUrl({ kind: 'url', account: 'owner@gmail.com', url }, accounts).ok).toBe(false);
    }
    expect(buildOpenInMyBrowserUrl({ kind: 'url', account: 'owner@gmail.com', url: 'https://mail.google.com/mail/u/0/#inbox' }, accounts).ok).toBe(true);
  });
  it('rejects credentials in the URL', () => {
    expect(buildOpenInMyBrowserUrl({ kind: 'url', account: 'owner@gmail.com', url: 'https://user:pw@docs.google.com/x' }, accounts).ok).toBe(false);
    expect(buildOpenInMyBrowserUrl({ kind: 'drive', account: 'owner@gmail.com', url: 'https://user@drive.google.com/x' }, accounts).ok).toBe(false);
  });
  it('refuses missing or unknown accounts and tells the model to ask', () => {
    for (const account of [undefined, '', 'stranger@gmail.com']) {
      const r = buildOpenInMyBrowserUrl({ kind: 'gmail', account, messageId: '18c3f2a9b7d4e5f6' }, accounts);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.error).toMatch(/Ask the owner/);
    }
    expect(buildOpenInMyBrowserUrl({ kind: 'gmail', account: 'a@b.com', messageId: '18c3f2a9b7d4e5f6' }, []).ok).toBe(false);
  });
  it('refuses an ambiguous account and a bad kind or message id', () => {
    expect(buildOpenInMyBrowserUrl({ kind: 'gmail', account: 'a@b.com', messageId: '18c3f2a9b7d4e5f6' }, ['a@b.com', 'A@B.com']).ok).toBe(false);
    expect(buildOpenInMyBrowserUrl({ kind: 'x', account: 'owner@gmail.com' }, accounts).ok).toBe(false);
    expect(buildOpenInMyBrowserUrl({ kind: 'gmail', account: 'owner@gmail.com', messageId: '../evil' }, accounts).ok).toBe(false);
  });
});
