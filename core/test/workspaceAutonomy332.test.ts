/**
 * Slice 332: fewer needless stops inside an Auto folder. Item A: delete / format words only ask when they are the command.
 */
import { describe, expect, it } from 'vitest';
import * as os from 'node:os';
import { folderAutoEscalation } from '../domain/permissionModes';
import { historyBudgetChars, TOOL_RESULT_MODEL_CAP_CHARS } from '../runtime/contextBudget';
import { COMMAND_OUTPUT_CHARS, headTailWithNotice } from '../runtime/piAgentEngine';

const where = os.tmpdir();
const esc = (command: string) => folderAutoEscalation({ command }, where);

describe('item A: verbs count only in command position', () => {
  it('does not ask for words that are only arguments or file names', () => {
    for (const c of ['npm run format', 'python tool.py --format json', 'git log --format=%H -5', 'node build.js rd', 'type rd.txt', 'python -m unittest discover -s tests', 'echo del', 'git log --format=%H && npm test']) {
      expect(esc(c), c).toBeNull();
    }
  });

  it('still asks when the verb is the command', () => {
    for (const c of [
      'del x.txt', 'dir && del x.txt', 'cmd /c del x.txt', 'cmd.exe /c "del x.txt"', 'echo hi | rd /s /q out', 'format D:',
      '"C:\\Windows\\System32\\format.com" D:', 'powershell -Command "Remove-Item x"', 'pwsh -c "ri x"', '@del x.txt', 'rm -rf .',
      'ERASE x', 'call del x', 'start /b del x', 'npx rimraf x && rm y', 'for %f in (*.tmp) do del %f', 'if exist a.txt del a.txt',
      'dir\nrmdir /s out', 'Get-ChildItem | ForEach-Object { rm $_ }', 'xargs -n1 rm', 'find . -exec rm {} ;', 'FOO=1 rm x',
      'git reset --hard', 'git clean -fd', 'curl http://x', 'pip install requests', 'npm exec rm x',
    ]) {
      expect(esc(c), c).not.toBeNull();
    }
  });

  it('keeps the reasons of before', () => {
    expect(esc('del x.txt')).toMatch(/permanent deletes/);
    expect(esc('git clean -fd')).toMatch(/permanent deletes/);
    expect(esc('format D:')).toMatch(/system commands/);
  });
});

describe('item A: no regression for commands whose verb is the command', () => {
  // The rule before this slice, kept here as the reference: every command below used to ask, and must still ask.
  const OLD_DELETE = /\b(?:del|erase|rm|rmdir|rd|remove-item|ri|git\s+(?:reset|clean))\b/i;
  const OLD_SYSTEM = /\b(?:git\s+(?:push|remote|fetch|pull|clone)|npm\s+(?:publish|install|i|ci|uninstall|add)|curl|wget|ssh|scp|shutdown|format|winget|choco)\b/i;
  it.each([
    'del a.txt', 'erase a.txt', 'rm a.txt', 'rmdir /s /q out', 'rd /s out', 'Remove-Item a -Recurse', 'ri a', 'git reset --soft HEAD~1', 'git clean -n',
    'git push origin main', 'git fetch', 'git pull', 'git clone x', 'npm publish', 'npm install -g x', 'npm uninstall x', 'curl x', 'wget x', 'ssh h', 'scp a h:', 'shutdown /s', 'winget install x', 'choco install x',
    'format C:', 'echo ok; del a.txt', 'echo ok & rd out', 'npm test && rm -rf dist', 'dir | format D:',
  ])('still asks: %s', (command) => {
    expect(OLD_DELETE.test(command) || OLD_SYSTEM.test(command), 'reference rule').toBe(true);
    expect(esc(command), command).not.toBeNull();
  });
});

describe('item A: a verb reached through a wrapper, a redirection or a quoted path still asks', () => {
  // Each of these runs a delete or a format although the verb is not the first word. The rule before this slice caught them all.
  const hidden = [
    'forfiles /p out /c "cmd /c del @file"',
    'powershell -ExecutionPolicy Bypass -Command "ri x.txt"',
    'powershell -NoProfile -Command Remove-Item x.txt',
    'start "" del x.txt',
    'start /b del x.txt',
    '>nul del x.txt',
    '> nul del x.txt',
    '2>nul del x.txt',
    'echo \`rm x.txt\`',
    'echo $(rm x.txt)',
    'for %f in (*.tmp) do del %f',
    'if exist x.txt del x.txt',
    '"C:\\Program Files\\tools\\del.exe" x.txt',
    'cmd.exe /d /s /c "rd /s /q out"',
    'find . -name x -exec rm {} +',
    'X=1 rm x.txt',
    '@del x.txt',
    'npm exec -- rm x.txt',
    'cmd /c format D:',
    'dir\ndel x.txt',
  ];
  for (const command of hidden) {
    it(`asks: ${command.replace(/\n/g, ' <newline> ')}`, () => { expect(esc(command)).not.toBeNull(); });
  }
  it('still lets plain arguments through', () => {
    for (const command of ['npm run format', 'git log --format=%H -5', 'python tool.py --format json > out.txt', 'node build.js rd', 'type rd.txt', 'python -m unittest discover -s tests 2>&1']) {
      expect(esc(command), command).toBeNull();
    }
  });
});

describe('item C: the history budget follows the window the turn really uses', () => {
  const fixed = { model: 'some-model', fixedChars: 10_000 };
  it('keeps more history for a 131072-token engine than for 32768 with the same fixed parts', () => {
    expect(historyBudgetChars({ ...fixed, windowTokens: 131_072 })).toBeGreaterThan(historyBudgetChars({ ...fixed, windowTokens: 32_768 }));
  });
  it('the 32768 (Ollama) number is the one from before the change', () => {
    // before: max(4000, floor(32768 * 3 * 0.5) - fixed) with the default 3 characters per token
    expect(historyBudgetChars({ ...fixed, windowTokens: 32_768 })).toBe(Math.floor(32_768 * 3 * 0.5) - 10_000);
    expect(historyBudgetChars({ ...fixed, windowTokens: 32_768 })).toBe(39_152);
    expect(historyBudgetChars({ model: 'some-model', fixedChars: 1_000_000, windowTokens: 32_768 })).toBe(4_000);
  });
});

describe('item D: a command\'s output keeps the general tool-result beginning and end', () => {
  it('30,000 characters: start and end are kept, the notice counts what was cut, and the whole result stays under the general cap', () => {
    const out = `${'a'.repeat(29_000)}${'END'.repeat(300)}\nTests: 2 failed`;
    const shown = headTailWithNotice(out);
    expect(shown.startsWith('a'.repeat(1_000))).toBe(true);
    expect(shown.endsWith('Tests: 2 failed')).toBe(true);
    expect(shown).toMatch(/\[output cut: \d+ characters are left out here/);
    expect(COMMAND_OUTPUT_CHARS).toBeGreaterThan(TOOL_RESULT_MODEL_CAP_CHARS - 1_000);
    const longestPrefix = 'Check failed. Timed out after 3600s; the command and all of its child processes were stopped.\n';
    expect((longestPrefix + shown).length).toBeLessThanOrEqual(TOOL_RESULT_MODEL_CAP_CHARS); // not cut a second time
  });
  it('3,000 characters are shown unchanged', () => {
    const out = 'x'.repeat(3_000);
    expect(headTailWithNotice(out)).toBe(out);
  });
});

describe('Room #347: a command that is only decided when it runs keeps the approval path', () => {
  const unclear = [
    '& $tool notes.txt',
    '$c = "del"; & $c notes.txt',
    '%TOOL% notes.txt',
    'cmd /c %X% notes.txt',
    'for %f in (*.txt) do %f',
    'iex "del notes.txt"',
    'Invoke-Expression $line',
    'echo del notes.txt | cmd',
    'type run.txt | powershell -',
    'powershell -enc ZABlAGwAIAB4AA==',
    'pwsh -e ZABlAGwAIAB4AA==',
    'echo $(cat cmd.txt)',
    'node build.js && `cat next.txt`',
    'eval "$CMD"',
    'bash -c "$CMD"',
  ];
  for (const command of unclear) {
    it(`asks: ${command}`, () => { expect(esc(command)).toMatch(/only decided when it runs/); });
  }
  it('a literal command with ordinary or variable arguments does not ask', () => {
    for (const command of [
      'npm run format',
      'prettier --format json src',
      'node tools/report.js --format table',
      'npm run eval',
      'echo $env:PATH',
      'npm test -- %NAME%',
      "$env:CI='1'; npm test",
      '$x = 5',
      'powershell -ExecutionPolicy Bypass -File build.ps1',
      'node -e "console.log(1)"',
      'python -m pytest tests | findstr passed',
    ]) expect(esc(command), command).toBeNull();
  });
});
