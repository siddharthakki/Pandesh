/**
 * Build 236: a nested db.transaction is a SAVEPOINT. A caller that catches an inner failure keeps the outer work and
 * none of the failed unit's partial writes; an uncaught inner failure still rolls back everything.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openDatabase, type CoreDatabase } from '../db/connection';

let dir: string;
let db: CoreDatabase;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'savepoint-'));
  db = openDatabase(path.join(dir, 't.db'));
  db.exec('CREATE TABLE t (v TEXT)');
});
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const values = () => db.all<{ v: string }>('SELECT v FROM t ORDER BY rowid').map((r) => r.v);

describe('nested transactions are savepoints', () => {
  it('a caught inner failure rolls back only that unit', () => {
    db.transaction(() => {
      db.run("INSERT INTO t VALUES ('a')");
      try {
        db.transaction(() => { db.run("INSERT INTO t VALUES ('partial')"); throw new Error('refused'); });
      } catch { /* the caller handles the refusal */ }
      db.transaction(() => { db.run("INSERT INTO t VALUES ('b')"); });
    });
    expect(values()).toEqual(['a', 'b']);
  });

  it('an uncaught inner failure still rolls back the whole transaction', () => {
    expect(() => db.transaction(() => {
      db.run("INSERT INTO t VALUES ('a')");
      db.transaction(() => { db.run("INSERT INTO t VALUES ('b')"); throw new Error('boom'); });
    })).toThrow('boom');
    expect(values()).toEqual([]);
    db.transaction(() => db.run("INSERT INTO t VALUES ('after')"));
    expect(values()).toEqual(['after']);
  });
});
