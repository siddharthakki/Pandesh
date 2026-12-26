/**
 * A brand-new database takes every migration in one transaction; an existing one still migrates step by step.
 * (runMigrations: one commit instead of one per migration for the database every test and every first start creates.)
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, appliedSchemaVersion, runMigrations } from '../db/migrations';

let dir: string;
let db: CoreDatabase;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-fresh-')); db = openDatabase(path.join(dir, 'core.db')); });
afterEach(() => { try { db.close(); } catch { /* closed */ } fs.rmSync(dir, { recursive: true, force: true }); });

const tables = (d: CoreDatabase) => d.all<{ name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name");

describe('migrations on a new and on an existing database', () => {
  it('a new database gets every migration, recorded in order, and passes the integrity check', () => {
    const { applied } = runMigrations(db);
    expect(applied).toEqual(MIGRATIONS.map((m) => m.version));
    expect(appliedSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version').map((r) => r.version)).toEqual(MIGRATIONS.map((m) => m.version));
    expect(db.integrityCheck()).toBe(true);
    expect(runMigrations(db).applied).toEqual([]);
  });

  // Build 304: the per-entity event lookups read the whole table (40% of Core's time in a profile). The index is added
  // without a numbered migration, so the schema version stays put and the previous build still opens the database.
  it('event lookups by entity and type use an index, on a new database and on one that was already migrated', () => {
    const plan = (d: CoreDatabase) => d.all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT metadata FROM runtime_events WHERE entityId = ? AND eventType = 'final_verification_recorded' ORDER BY sequence DESC LIMIT 1", ['att_x']).map((r) => r.detail).join(' | ');
    runMigrations(db);
    expect(plan(db)).toMatch(/SEARCH runtime_events USING (COVERING )?INDEX idx_runtime_events_entity_type/);
    expect(plan(db)).not.toMatch(/SCAN/);
    // A database from the previous build: migrated, without the index.
    const byKind = () => db.all<{ detail: string }>("EXPLAIN QUERY PLAN SELECT entityId FROM runtime_events WHERE eventType = 'cloud_offer'").map((r) => r.detail).join(' ');
    expect(byKind()).toMatch(/idx_runtime_events_type/);
    db.exec('DROP INDEX idx_runtime_events_entity_type; DROP INDEX idx_runtime_events_type;');
    expect(plan(db)).toMatch(/SCAN/);
    expect(runMigrations(db).applied).toEqual([]);
    expect(appliedSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(plan(db)).toMatch(/idx_runtime_events_entity_type/); expect(byKind()).toMatch(/idx_runtime_events_type/);
  });

  it('an existing database one version behind applies only what is missing and ends with the same schema', () => {
    runMigrations(db);
    const full = tables(db);
    // Put it back to the previous build's schema: forget the last migration and what it created.
    const last = MIGRATIONS[MIGRATIONS.length - 1];
    // The tables the last migration creates (their indexes go with them), read from its SQL rather than named here,
    // so the test follows whichever migration is last.
    const created = [...last.sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/gi)].map((m) => m[1]);
    // ... and the columns it adds to an existing table (migration 61 adds columns only).
    const added = [...last.sql.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/gi)].map((m) => [m[1], m[2]]);
    expect(created.length + added.length).toBeGreaterThan(0);
    for (const t of created) db.exec(`DROP TABLE IF EXISTS ${t};`);
    for (const [t, c] of added) db.exec(`ALTER TABLE ${t} DROP COLUMN ${c};`);
    db.run('DELETE FROM schema_migrations WHERE version = ?', [last.version]);
    // Version numbers may have gaps (59 belongs to another branch): the previous schema is the migration before the last one.
    expect(appliedSchemaVersion(db)).toBe(MIGRATIONS[MIGRATIONS.length - 2].version);
    expect(runMigrations(db).applied).toEqual([last.version]);
    expect(tables(db)).toEqual(full);
  });

  it('a new database that fails part-way keeps nothing: no table, no migration record', () => {
    const broken = { version: LATEST_SCHEMA_VERSION + 1, description: 'broken on purpose', sql: 'CREATE TABLE ok_before_failure (id TEXT); CREATE TABLE (' };
    MIGRATIONS.push(broken);
    try {
      expect(() => runMigrations(db)).toThrow();
    } finally {
      MIGRATIONS.pop();
    }
    expect(appliedSchemaVersion(db)).toBe(0);
    expect(tables(db).filter((t) => t.name !== 'schema_migrations' && t.name !== 'core_metadata')).toEqual([]);
    // The same database then migrates cleanly.
    expect(runMigrations(db).applied).toHaveLength(MIGRATIONS.length);
  });
});
