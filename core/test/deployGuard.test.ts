/** The deploy idle guard: busy for a recent user message, a long-quiet running attempt, an active mission or a scheduled task about to fire; fails closed. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

let dir: string;
let db: DatabaseSync;
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-guard-'));
  fs.mkdirSync(path.join(dir, 'KarkeDikha', 'desktop'), { recursive: true });
  db = new DatabaseSync(path.join(dir, 'KarkeDikha', 'desktop', 'core.db'));
  db.exec(`
    CREATE TABLE conversation_messages (role TEXT, createdAt TEXT);
    CREATE TABLE attempts (id TEXT, status TEXT, updatedAt TEXT);
    CREATE TABLE tool_invocations (id TEXT, status TEXT, startedAt TEXT);
    CREATE TABLE missions (id TEXT, status TEXT, updatedAt TEXT);
    CREATE TABLE background_tasks (id TEXT, status TEXT, updatedAt TEXT);
    CREATE TABLE scheduled_tasks (id TEXT, nextRunAt TEXT);
    CREATE TABLE runtime_events (createdAt TEXT);
  `);
  db.prepare('INSERT INTO conversation_messages VALUES (?, ?)').run('user', iso(60));
  db.prepare('INSERT INTO runtime_events VALUES (?)').run(iso(60));
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function guard(): { busy: boolean; reasons: string[] } {
  db.close();
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(process.cwd(), 'scripts', 'deploy-guard.mjs')], { env: { ...process.env, LOCALAPPDATA: dir }, encoding: 'utf8' });
  db = new DatabaseSync(path.join(dir, 'KarkeDikha', 'desktop', 'core.db'));
  return JSON.parse(r.stdout.trim().split('\n').pop()!);
}

describe('deploy idle guard', () => {
  it('is idle when nothing happened for an hour', () => { expect(guard()).toEqual({ busy: false, reasons: [] }); });
  it('is busy for a user message in the last 5 minutes', () => {
    db.prepare('INSERT INTO conversation_messages VALUES (?, ?)').run('user', iso(2));
    expect(guard().reasons.join()).toMatch(/user message/);
  });
  it('is busy for a running attempt that has been quiet for 40 minutes (a long job), but not for a 20-hour-old leftover', () => {
    db.prepare('INSERT INTO attempts VALUES (?, ?, ?)').run('att_long', 'running', iso(40));
    expect(guard().reasons.join()).toMatch(/att_long/);
    db.prepare("UPDATE attempts SET updatedAt = ?").run(iso(20 * 60));
    expect(guard().busy).toBe(false);
  });
  it('is busy for an active mission, a queued background task, a scheduled task about to fire and fresh events', () => {
    db.prepare('INSERT INTO missions VALUES (?, ?, ?)').run('m1', 'running', iso(3));
    db.prepare('INSERT INTO background_tasks VALUES (?, ?, ?)').run('b1', 'queued', iso(3));
    db.prepare('INSERT INTO scheduled_tasks VALUES (?, ?)').run('s1', new Date(Date.now() + 2 * 60_000).toISOString());
    db.prepare('INSERT INTO runtime_events VALUES (?)').run(iso(0.5));
    const reasons = guard().reasons.join('|');
    for (const word of ['mission m1', 'background task b1', 'scheduled task s1', 'runtime event']) expect(reasons).toContain(word);
  });
  it('fails closed when the database cannot be read', () => {
    db.close();
    fs.rmSync(path.join(dir, 'KarkeDikha'), { recursive: true, force: true });
    const r = spawnSync(process.execPath, ['--no-warnings', path.join(process.cwd(), 'scripts', 'deploy-guard.mjs')], { env: { ...process.env, LOCALAPPDATA: dir }, encoding: 'utf8' });
    expect(JSON.parse(r.stdout.trim()).busy).toBe(true);
    fs.mkdirSync(path.join(dir, 'KarkeDikha', 'desktop'), { recursive: true });
    db = new DatabaseSync(path.join(dir, 'KarkeDikha', 'desktop', 'core.db'));
  });
});
