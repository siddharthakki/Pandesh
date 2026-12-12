import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { CLOUD_HARNESS_TEST_TOOLS, cloudHarnessTestFolder, harnessTestPathRefusal } from '../runtime/cloudDataBoundary';

// Build 322: the scratch-only harness test lets a cloud model work in one test folder. Production never qualifies.
describe('cloud harness test folder', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-test-'));
  const local = path.join(os.tmpdir(), 'not-production-localappdata');
  const scratchEnv = { PANDESH_CLOUD_HARNESS_TEST_FOLDER: folder, KARKEDIKHA_CORE_PORT: '3992', LOCALAPPDATA: local, KARKEDIKHA_DESKTOP_DATA_DIR: 'D:/PandeshP0Dev/profile' };

  it('applies only on a fixed scratch port, with the chat in that exact folder', () => {
    expect(cloudHarnessTestFolder(scratchEnv, folder)).toBe(path.resolve(folder));
    expect(cloudHarnessTestFolder({ ...scratchEnv, KARKEDIKHA_CORE_PORT: undefined }, folder)).toBeNull();
    expect(cloudHarnessTestFolder({ ...scratchEnv, KARKEDIKHA_CORE_PORT: '3030' }, folder)).toBeNull();
    expect(cloudHarnessTestFolder({ ...scratchEnv, PANDESH_CLOUD_HARNESS_TEST_FOLDER: undefined }, folder)).toBeNull();
    expect(cloudHarnessTestFolder(scratchEnv, path.join(folder, 'sub'))).toBeNull();
    expect(cloudHarnessTestFolder(scratchEnv, null)).toBeNull();
  });

  it('never applies to the production profile', () => {
    expect(cloudHarnessTestFolder({ ...scratchEnv, KARKEDIKHA_DESKTOP_DATA_DIR: path.join(local, 'KarkeDikha', 'desktop') }, folder)).toBeNull();
    const inProd = path.join(local, 'KarkeDikha', 'ws');
    expect(cloudHarnessTestFolder({ ...scratchEnv, PANDESH_CLOUD_HARNESS_TEST_FOLDER: inProd }, inProd)).toBeNull();
  });

  it('keeps PC use, Google, voice and memory off the list', () => {
    for (const t of ['desktop_act', 'operate_act', 'browser_click', 'memory_remember', 'personal_overview', 'set_voice_engine', 'open_app', 'system_kill_process', 'read_file_outside_workspace']) {
      expect(CLOUD_HARNESS_TEST_TOOLS.has(t)).toBe(false);
    }
    for (const t of ['read_file', 'write_file', 'run_command', 'create_office_document', 'document_read']) expect(CLOUD_HARNESS_TEST_TOOLS.has(t)).toBe(true);
  });

  it('refuses paths and commands that leave the folder', () => {
    expect(harnessTestPathRefusal(folder, { filePath: 'src/a.ts', content: 'see C:\\Windows in docs' })).toBeNull();
    expect(harnessTestPathRefusal(folder, { filePath: path.join(folder, 'b.txt') })).toBeNull();
    expect(harnessTestPathRefusal(folder, { filePath: '../escape.txt' })).toMatch(/outside the test folder/);
    expect(harnessTestPathRefusal(folder, { path: 'C:\\Windows\\win.ini' })).toMatch(/outside the test folder/);
    expect(harnessTestPathRefusal(folder, { command: 'npm test', cwd: '.' })).toBeNull();
    expect(harnessTestPathRefusal(folder, { command: 'type C:\\Users\\someone\\secret.txt' })).toMatch(/outside the test folder/);
    expect(harnessTestPathRefusal(folder, { url: 'https://example.com/a.pdf', destination: 'a.pdf' })).toBeNull();
  });
});
