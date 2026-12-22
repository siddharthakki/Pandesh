import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOperatorCapabilityAdapter, missingWanted, receiptVerification, rememberWanted } from '../runtime/operatorCapability';
import { evaluateTurnOutcome, judgeTurn, type TurnToolCall } from '../runtime/turnOutcome';
import { leadStatusLine } from '../runtime/actionClaims';
import { OperatorControl } from '../runtime/operatorControl';

/**
 * Mission run mission-pkg16 (packaged b321, 2026-12-13): operate_browser_act {click Uploader name, type "Test Buyer", upload,
 * click Upload report} was refused (uploading goes through operate_browser_send). The model's send carried only the upload
 * and the click; the receipt showed an empty uploader and the turn ended "completed". Values asked for in a refused call
 * must reach the send, and the receipt must show them before the work counts as done.
 */

describe('values asked for, kept across a tool switch (mission-pkg16)', () => {
  it('remembers a typed value per tab and field; a newer ask for the same field replaces it', () => {
    let w = rememberWanted([], 'T1', [{ field: 'Uploader name', text: 'Test Buyer' }, { field: '', text: 'x' }, { field: 'Notes', text: '  ' }]);
    expect(w).toEqual([{ tabId: 'T1', field: 'Uploader name', text: 'Test Buyer' }]);
    w = rememberWanted(w, 'T1', [{ field: 'uploader  name', text: 'Ann Lee' }]);
    expect(w).toEqual([{ tabId: 'T1', field: 'uploader  name', text: 'Ann Lee' }]);
  });

  it('finds the asked-for value the form does not hold, only for fields this page has', () => {
    const w = rememberWanted([], 'T1', [{ field: 'Uploader name', text: 'Test Buyer' }, { field: 'Email', text: 'a@b.test' }]);
    const fields = new Map([['p2:5', { name: 'Uploader name', value: '' }]]);
    expect(missingWanted(w, 'T1', fields)).toEqual([{ tabId: 'T1', field: 'Uploader name', text: 'Test Buyer', ref: 'p2:5', holds: '' }]);
    expect(missingWanted(w, 'T1', new Map([['p2:5', { name: 'Uploader name', value: 'Test  Buyer' }]]))).toEqual([]);
    expect(missingWanted(w, 'T2', fields)).toEqual([]);
    // mission-pkg23: a retried type left the value twice in the field.
    expect(missingWanted(w, 'T1', new Map([['p2:5', { name: 'Uploader name', value: 'Test BuyerTest Buyer' }]]))).toHaveLength(1);
  });

  it('a receipt that shows the value twice or inside a longer word does not show it as asked (mission-pkg23)', () => {
    expect(receiptVerification([{ field: 'Uploader name', text: 'Test Buyer' }], [], 'Uploader: Test BuyerTest Buyer').coversObjective).toBe(false);
    expect(receiptVerification([{ field: 'Uploader name', text: 'Test Buyer' }], [], 'Uploader: Test Buyers').coversObjective).toBe(false);
    expect(receiptVerification([{ field: 'Uploader name', text: 'Test Buyer' }], [], 'Uploader: Test Buyer.').coversObjective).toBe(true);
  });

  it('checks the page after sending for every value that went in', () => {
    const good = receiptVerification([{ field: 'Uploader name', text: 'Test Buyer' }], ['q4-2026-final.csv'], 'Upload receipt: U-2001\nFile: q4-2026-final.csv\nUploader: Test Buyer');
    expect(good.coversObjective).toBe(true);
    const bad = receiptVerification([{ field: 'Uploader name', text: 'Test Buyer' }], ['q4-2026-final.csv'], 'Upload receipt: U-2001\nFile: q4-2026-final.csv\nUploader:');
    expect(bad.coversObjective).toBe(false);
    expect(bad.detail).toMatch(/does not show Uploader name "Test Buyer"/);
    // A receipt that does not repeat the file name is reported in the checks, not judged.
    expect(receiptVerification([], ['a.csv'], 'Thanks').coversObjective).toBe(true);
  });
});

describe('stopping with work left (mission-pkg20, 2026-12-14)', () => {
  const plan = [{ status: 'completed' }, { status: 'completed' }, { status: 'pending' }, { status: 'pending' }];
  it('an admission of steps not done with plan steps open is nudged once to carry on', async () => {
    const { stoppedWithOpenSteps } = await import('../runtime/piAgentEngine');
    expect(stoppedWithOpenSteps('I have successfully renamed the file to `q4-2026-final.csv` in your downloads folder. However, I have not yet uploaded it to the shop\'s Upload page, so I do not have the upload receipt number or the SHA-256 hash to provide to you.\n\n**Plan steps not ticked off (1 of 4 done): "Upload".**', plan)).toBe(true);
  });
  it('a finished report whose last step was not ticked off, a blocked step, or a finished plan is not', async () => {
    const { stoppedWithOpenSteps } = await import('../runtime/piAgentEngine');
    // mission-pkg16: the receipt was reported; only the "report" step was left unticked.
    expect(stoppedWithOpenSteps('The upload was successful.\n\n**Receipt Number:** U-2001\n\n**Plan steps not ticked off (3 of 4 done): "Report receipt number and SHA-256".**', plan)).toBe(false);
    expect(stoppedWithOpenSteps('I could not upload it: the site refused the file, so it has not been uploaded.', plan)).toBe(false);
    expect(stoppedWithOpenSteps('I have not yet uploaded it.', [{ status: 'completed' }])).toBe(false);
  });
});

/** A fake cua-driver showing the test shop's Upload page in one Chrome window (a decoy tab of the same page was open first). */
function fakeShop(opts: { dropsUploader?: boolean; leavesSite?: boolean; unreadableAfterSend?: boolean } = {}) {
  const site = 'http://127.0.0.1:8765';
  const tabs = [{ tab_id: 'T0', url: `${site}/upload?decoy=1`, title: 'Upload a report - decoy' }];
  const form = { uploader: '', file: '' };
  let receipt: { uploader: string; file: string } | null = null;
  let snap = 0;
  const posts: Array<{ uploader: string; file: string }> = [];
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const ok = (structured: Record<string, unknown>, text = '') => ({ text, structured, isError: false });
  return {
    posts, calls, tabs,
    // CU-5: Pandesh starts its own Chrome (own profile); the fake "starts" it by adding the new tab.
    launchChrome: (_exe: string, args: string[]) => { calls.push({ name: 'launch_chrome', args: { args } }); tabs.push({ tab_id: 'T1', url: `${site}/upload`, title: 'Upload a report' }); },
    stop: () => undefined,
    call: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === 'list_windows') return ok({ windows: [{ window_id: 9, pid: 99, app_name: 'chrome.exe', title: 'Upload a report - Google Chrome' }] });
      if (name === 'launch_app') { tabs.push({ tab_id: 'T1', url: `${site}/upload`, title: 'Upload a report' }); return ok({ pid: 99 }); }
      if (name === 'get_browser_state') {
        if (!args.snapshot_format) return ok({ target_id: 'TG', tabs, url: tabs[tabs.length - 1].url, title: tabs[tabs.length - 1].title });
        if (opts.unreadableAfterSend && receipt) return { text: 'the page is not readable', structured: {}, isError: true };
        snap += 1;
        const p = `p${snap}`;
        const elements = receipt
          ? [{ ref: `${p}:1`, role: 'heading', name: 'Upload receipt' }, { ref: `${p}:2`, role: 'statictext', name: 'Upload receipt: U-2001' }, { ref: `${p}:3`, role: 'statictext', name: `File: ${receipt.file}` }, { ref: `${p}:4`, role: 'statictext', name: `Uploader: ${receipt.uploader}` }]
          : [{ ref: `${p}:5`, role: 'textbox', name: 'Uploader name', value: form.uploader }, { ref: `${p}:6`, role: 'button', name: 'Report file', value: form.file || 'No file chosen', actions: ['click', 'upload'] }, { ref: `${p}:7`, role: 'button', name: 'Upload report' }];
        return ok({ status: 'ok', url: tabs[tabs.length - 1].url, title: receipt ? 'Upload receipt' : 'Upload a report', elements }, `semantic snapshot ${p} of ${site}/upload`);
      }
      if (name === 'browser_type') { form.uploader = args.replace ? String(args.text) : form.uploader + String(args.text); return ok({ status: 'ok' }); }
      if (name === 'browser_set_input_files') { form.file = path.basename(String((args.files as string[])[0])); return ok({ status: 'ok' }); }
      if (name === 'browser_click') {
        if (/:7$/.test(String(args.ref))) { receipt = { uploader: opts.dropsUploader ? '' : form.uploader, file: form.file }; posts.push({ ...form }); tabs[1].title = 'Upload receipt'; if (opts.leavesSite) tabs[1].url = 'http://other.example/receipt'; }
        return ok({ status: 'ok' });
      }
      return ok({});
    },
  };
}

const chromeInstalled = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].some((p) => fs.existsSync(p));

describe.skipIf(!chromeInstalled || !!process.env.PANDESH_OPERATOR_CHROME_PROFILE)('the mission-pkg16 sequence through operate_browser_act then operate_browser_send', () => {
  const setup = async (opts: { dropsUploader?: boolean; leavesSite?: boolean; unreadableAfterSend?: boolean; publicWebReads?: boolean } = {}, control?: OperatorControl) => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'carry-'));
    const file = path.join(ws, 'q4-2026-final.csv');
    fs.writeFileSync(file, 'region,total\nnorth,20000\n');
    const driver = fakeShop(opts);
    const a = createOperatorCapabilityAdapter({ driver: driver as never, dataDir: ws, launchChrome: driver.launchChrome, chromePids: () => [99], ...(control ? { control } : {}) });
    const ctx = { cwd: ws, correlationId: `carry-${Math.random()}`, ...(opts.publicWebReads ? { publicWebReads: true } : {}) } as never;
    const run = (name: string, args: Record<string, unknown>) => a.run({ id: name, name, arguments: args } as never, ctx);
    expect((await run('operate_browser_open', { url: 'http://127.0.0.1:8765/upload' })).status).toBe('succeeded');
    expect((await run('operate_browser_read', {})).output).toContain('Uploader name');
    return { driver, file, run, ws };
  };

  // Owner directive 2026-12-15 (CU-5): browser work never happens in the user's own Chrome profile.
  it("CU-5: Pandesh's Chrome runs only on its own profile; the user's Chrome is never launched or used", async () => {
    const { driver, ws } = await setup();
    const launches = driver.calls.filter((c) => c.name === 'launch_chrome').map((c) => (c.args.args as string[]));
    expect(launches).toHaveLength(1);
    expect(launches[0][0]).toBe(`--user-data-dir=${path.join(ws, 'operator-chrome-profile')}`);
    expect(driver.calls.some((c) => c.name === 'launch_app')).toBe(false);
    expect(driver.calls.some((c) => c.name === 'list_windows' && c.args.app === 'chrome')).toBe(false);
  });

  it('a send that drops the refused call\'s uploader name is not sent; with it, the receipt is checked and shows it', async () => {
    const { driver, file, run } = await setup();
    // The model's first try, exactly as in mission-pkg16 (value written as "value").
    const refused = await run('operate_browser_act', { steps: [{ action: 'click', ref: 'p1:5' }, { action: 'type', ref: 'p1:5', value: 'Test Buyer' }, { action: 'upload', file, ref: 'p1:6' }, { action: 'click', name: 'Upload report', ref: 'p1:7' }] });
    expect(refused.status).toBe('failed');
    expect(refused.resultCategory).toBe('operator_use_send');
    expect(refused.output).toMatch(/Nothing in this call ran/);
    expect(refused.output).toContain('{action: "type", name: "Uploader name", text: "Test Buyer"}');
    // Its send, without the name: nothing is posted.
    const dropped = await run('operate_browser_send', { steps: [{ action: 'upload', file, ref: 'p1:6' }, { action: 'click', name: 'Upload report', ref: 'p1:7' }], summary: 'Upload with uploader name Test Buyer' });
    expect(dropped.status).toBe('failed');
    expect(dropped.output).toMatch(/NOT sent: Uploader name should hold "Test Buyer" \(asked for earlier in this task\) but holds ""/);
    expect(driver.posts).toHaveLength(0);
    // The corrected send: posted once, and the receipt is compared with what went in.
    await run('operate_browser_read', {});
    const sent = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }], summary: 'Upload with uploader name Test Buyer' });
    expect(sent.status).toBe('succeeded');
    expect(driver.posts).toEqual([{ uploader: 'Test Buyer', file: 'q4-2026-final.csv' }]);
    expect(sent.output).toContain('checked: the page after sending shows Uploader name "Test Buyer"');
    expect(sent.verification?.coversObjective).toBe(true);
  });

  it('a send retried after it stopped at the click types the value once, not twice (mission-pkg23)', async () => {
    const { driver, file, run } = await setup();
    const first = await run('operate_browser_send', { steps: [{ action: 'type', locator: { name: 'Uploader name', role: 'textbox' }, value: 'Test Buyer' }, { action: 'click', locator: { name: 'Upload report', role: 'button' } }], summary: 'Upload as Test Buyer' });
    expect(first.status).toBe('failed');
    expect(first.output).toMatch(/NOT sent: no file is chosen/);
    const again = await run('operate_browser_send', { steps: [{ action: 'type', locator: { name: 'Uploader name', role: 'textbox' }, value: 'Test Buyer' }, { action: 'upload', file, locator: { name: 'Report file', role: 'button' } }, { action: 'click', locator: { name: 'Upload report', role: 'button' } }], summary: 'Upload as Test Buyer' });
    expect(again.status, again.output).toBe('succeeded');
    expect(driver.posts).toEqual([{ uploader: 'Test Buyer', file: 'q4-2026-final.csv' }]);
    expect(again.verification?.coversObjective).toBe(true);
  });

  it('a receipt that does not show the sent value keeps the turn from counting as done, and says not to send again', async () => {
    const { driver, file, run } = await setup({ dropsUploader: true });
    const sent = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }], summary: 'Upload with uploader name Test Buyer' });
    expect(sent.status).toBe('succeeded');
    expect(driver.posts).toHaveLength(1);
    expect(sent.verification?.coversObjective).toBe(false);
    expect(sent.output).toMatch(/SENT, BUT NOT AS ASKED: the page after sending does not show Uploader name "Test Buyer"\. It WAS sent once: do not send it again/);
    // The turn judge reads that verification: not done as asked (never verified), and the reply cannot open as plain success.
    const calls: TurnToolCall[] = [
      { tool: 'operate_browser_open', status: 'completed', callId: 'o', result: { content: [{ type: 'text', text: 'Opened' }] } },
      { tool: 'operate_browser_send', status: 'completed', callId: 's', result: { content: [{ type: 'text', text: sent.output }], details: { verification: sent.verification } } },
    ];
    const judged = judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0 });
    expect(judged.state).toBe('failed');
    expect(judged.cause).toBe('verification_failed');
    const legacy = evaluateTurnOutcome(calls);
    const line = leadStatusLine({ reply: 'The upload was successful. Receipt U-2001.', verdict: legacy.verdict, reason: legacy.reason, failed: legacy.failed, refused: legacy.refused, withheldCount: 0, state: judged.state, cause: judged.cause, stateReason: judged.reason });
    expect(line).toMatch(/NOT DONE.*SENT, BUT NOT AS ASKED: the page after sending does not show Uploader name "Test Buyer"/);
  });

  // Build 326 (computer-use audit 2026-12-16, defect 8): the site is checked before every step and after every click.
  it('a tab that moved to another site is not acted on, and a send approved for the first site is not sent from it', async () => {
    const { driver, file, run } = await setup();
    driver.tabs[1].url = 'http://other.example/phish';
    const act = await run('operate_browser_act', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }] });
    expect(act.status).toBe('failed');
    expect(act.resultCategory).toBe('operator_site_not_approved');
    expect(act.output).toMatch(/the tab is now on other\.example, which you have not approved/);
    const sent = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }], summary: 'Upload' });
    expect(sent.status).toBe('failed');
    expect(sent.resultCategory).toBe('operator_site_not_approved');
    expect(driver.posts).toHaveLength(0);
    expect(driver.calls.filter((c) => c.name === 'browser_type' || c.name === 'browser_click' || c.name === 'browser_set_input_files')).toHaveLength(0);
  });

  // Owner 2026-12-20 (ledger W2): 23 of 25 failed reads were a page that had moved to another public site.
  it('when public reads need no card, a tab that moved to another public site is read on; a private address is not, and nothing is sent there', async () => {
    const { driver, file, run } = await setup({ publicWebReads: true });
    driver.tabs[1].url = 'https://www.example.org/next';
    const read = await run('operate_browser_read', {});
    expect(read.status, read.output).toBe('succeeded');
    expect(read.output).toContain('example.org');
    const sent = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }], summary: 'Upload' });
    expect(sent.resultCategory).toBe('operator_site_not_approved');
    expect(driver.posts).toHaveLength(0);
    driver.tabs[1].url = 'http://192.168.1.1/admin';
    const local = await run('operate_browser_read', {});
    expect(local.resultCategory, local.output).toBe('operator_site_not_approved');
  });

  it('a click that takes the tab off the approved site ends the call: later steps do not run and the page it led to is not read', async () => {
    const { driver, file, run } = await setup({ leavesSite: true });
    const sent = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }, { action: 'click', name: 'Anything else' }], summary: 'Upload' });
    expect(driver.posts).toHaveLength(1);
    expect(sent.status).toBe('failed');
    expect(sent.resultCategory).toBe('operator_site_not_approved');
    expect(sent.output).toMatch(/after that click the tab is on other\.example, which you have not approved/);
    expect(sent.output).toMatch(/The click itself WAS made: do not repeat it/);
    expect(sent.verification).toBeUndefined();
  });

  // Build 326 (audit defect 3): Stop and Pause cover the browser steps too, between steps, as in operate_act.
  it('Stop between two browser steps ends the call: the second step never runs and the first is reported', async () => {
    const control: OperatorControl = new OperatorControl({ pollMs: 1, sleep: async () => { control.stop(); } });
    const { driver, run } = await setup({}, control);
    const call0 = driver.call;
    driver.call = async (name: string, args: Record<string, unknown>) => { const r = await call0(name, args); if (name === 'browser_type') control.stop(); return r; };
    const r = await run('operate_browser_act', { steps: [{ action: 'type', name: 'Uploader name', text: 'A' }, { action: 'type', name: 'Uploader name', text: 'B' }] });
    expect(r.status).toBe('failed');
    expect(r.resultCategory).toBe('operator_stopped');
    expect(r.output).toMatch(/done: type "A" into Uploader name/);
    expect(r.output).toMatch(/STOPPED: stopped by the user/);
    expect(driver.calls.filter((c) => c.name === 'browser_type')).toHaveLength(1);
  });

  it('a Pause that is never resumed stops a browser send before its first step', async () => {
    const control = new OperatorControl({ pauseMaxMs: 3, pollMs: 1, sleep: async () => undefined });
    const { driver, file, run } = await setup({}, control);
    control.pause();
    const r = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'A' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }], summary: 'x' });
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/paused by the user/);
    expect(driver.posts).toHaveLength(0);
    expect(driver.calls.filter((c) => c.name === 'browser_type' || c.name === 'browser_click')).toHaveLength(0);
  });

  // Build 326 (defect 7): an unreadable page after a send is "unknown": never ok, never "stored but not as asked".
  it('an unreadable page after sending gives a verification that is not ok and does not claim "not as asked"', async () => {
    const { driver, file, run } = await setup({ unreadableAfterSend: true });
    const sent = await run('operate_browser_send', { steps: [{ action: 'type', name: 'Uploader name', text: 'Test Buyer' }, { action: 'upload', file, name: 'Report file' }, { action: 'click', name: 'Upload report' }], summary: 'Upload' });
    expect(driver.posts).toHaveLength(1);
    expect(sent.status).toBe('succeeded');
    expect(sent.output).toMatch(/NOT VERIFIED: the page after sending could not be read/);
    expect(sent.verification?.ok).toBe(false);
    expect(sent.verification?.coversObjective).toBeUndefined();
    expect(sent.verification?.detail).toMatch(/SENT, BUT NOT CHECKED/);
  });
});
