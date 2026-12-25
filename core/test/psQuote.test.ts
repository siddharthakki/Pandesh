import { describe, expect, it } from 'vitest';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { psQuote } from '../runtime/psQuote';

const NASTY = ["it's", 'don\u2019t; Write-Output BROKE_OUT #', '\u2018a\u2019 \u201Ab\u201B', "''", '$env:PATH `n $(1+1) "x"', 'plain'];

describe('text inside a PowerShell script', () => {
  it.runIf(process.platform === 'win32')('comes back as it was, whichever apostrophe it holds', () => {
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${NASTY.map((t) => `[Console]::WriteLine(${psQuote(t)})`).join('; ')}`;
    const out = cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true });
    expect(out.replace(/\r/g, '').trimEnd().split('\n')).toEqual(NASTY);
  }, 30_000);

  it('no script of Core quotes only the straight one', () => {
    const wrong: string[] = [];
    const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.ts') && fs.readFileSync(p, 'utf8').includes(`.replace(/'/g, "''")`)) wrong.push(p); } };
    walk(path.resolve(__dirname, '../runtime'));
    expect(wrong).toEqual([]);
  });
});
