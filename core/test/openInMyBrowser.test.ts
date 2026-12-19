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
  it('rejects Google look-alikes, plain-http Google pages and non-web schemes (any other public site opens as a web page)', () => {
    for (const url of ['http://docs.google.com/x', 'https://docs.google.com.evil.com/x', 'file:///C:/x', 'javascript:alert(1)']) {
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

describe('any public web page opens in the owner\'s own browser (2026-12-20)', () => {
  it('opens a public site with no account, as kind web or as a non-Google url', () => {
    const a = buildOpenInMyBrowserUrl({ kind: 'web', url: 'https://www.kleinanzeigen.de/s-suchanfrage.html?keywords=4tb+nvme+ssd' }, []);
    expect(a).toEqual({ ok: true, url: 'https://www.kleinanzeigen.de/s-suchanfrage.html?keywords=4tb+nvme+ssd', label: 'www.kleinanzeigen.de' });
    expect(buildOpenInMyBrowserUrl({ kind: 'url', url: 'http://example.com/page' }, []).ok).toBe(true);
  });
  it('refuses credentials, other schemes, localhost and private network addresses', () => {
    for (const url of ['https://user:pw@example.com/', 'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'http://localhost:3030/v1/health', 'http://127.0.0.1:8188/', 'http://192.168.1.10/', 'http://10.0.0.5/', 'http://172.20.1.1/', 'http://printer.local/', 'http://[::1]/', 'http://intranet/'])
      expect(buildOpenInMyBrowserUrl({ kind: 'web', url }, []).ok).toBe(false);
  });
  it('a Google account page still needs the account', () => {
    expect(buildOpenInMyBrowserUrl({ kind: 'url', url: 'https://drive.google.com/file/d/abc' }, []).ok).toBe(false);
  });
});
