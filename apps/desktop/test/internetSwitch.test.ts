/** The globe next to the message box: kept across restarts, shown in the snapshot, and the same switch for the phone. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DesktopSession } from '../src/host/desktopSession';
import { phoneState } from '../src/host/mobileState';

let dataDir: string;
beforeEach(() => { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-internet-switch-')); });
afterEach(() => { fs.rmSync(dataDir, { recursive: true, force: true }); });

it('is on at first, and off stays off after a restart', () => {
  const host = new DesktopSession({ productRoot: process.cwd(), dataDir });
  expect(host.snapshot().internetOn).toBe(true);
  expect(host.setInternet(false).internetOn).toBe(false);
  const again = new DesktopSession({ productRoot: process.cwd(), dataDir });
  expect(again.internetOn()).toBe(false);
  expect(phoneState(again.snapshot()).internetOn).toBe(false);
  expect(again.setInternet(true).internetOn).toBe(true);
});
