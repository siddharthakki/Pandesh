/**
 * The German dictionary of Windows (ISpellChecker), and the one repair with it (germanWords.ts has the rules). It is part of Windows 10 and 11,
 * works offline and needs no download; where the language is not installed the text stays as it is.
 */
import { spawn } from 'child_process';
import { isEnglishLine } from './fileLanguage';
import { isLongGerman, oddWords, oddWordsPrompt, onlyProse, putRight, readPairs } from '../domain/germanWords';

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$text = (New-Object IO.StreamReader([Console]::OpenStandardInput(), (New-Object Text.UTF8Encoding $false))).ReadToEnd()
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Collections.Generic;
[ComImport, Guid("B7C82D61-FBE8-4B47-9B27-6C0D2E0DE0A3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface ISpellingError { uint StartIndex(); uint Length(); }
[ComImport, Guid("803E3BD4-2828-4410-8290-418D1D73C762"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface IEnumSpellingError { [PreserveSig] int Next(out ISpellingError v); }
[ComImport, Guid("B6FD0B71-E2BC-4653-8D05-F197E412770B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface ISpellChecker { [return: MarshalAs(UnmanagedType.LPWStr)] string LanguageTag(); IEnumSpellingError Check([MarshalAs(UnmanagedType.LPWStr)] string text); }
[ComImport, Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface ISpellCheckerFactory { IntPtr SupportedLanguages(); int IsSupported([MarshalAs(UnmanagedType.LPWStr)] string tag); ISpellChecker CreateSpellChecker([MarshalAs(UnmanagedType.LPWStr)] string tag); }
[ComImport, Guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC")] public class SpellCheckerFactory { }
public static class Words { public static List<string> Unknown(string tag, string text) { var f = (ISpellCheckerFactory)new SpellCheckerFactory(); if (f.IsSupported(tag) == 0) return null; var r = new List<string>(); foreach (var line in text.Split('\n')) { if (line.Trim().Length == 0) continue; var e = f.CreateSpellChecker(tag).Check(line); ISpellingError x; while (e.Next(out x) == 0 && x != null) r.Add(line.Substring((int)x.StartIndex(), (int)x.Length())); } return r; } }
'@
$w = [Words]::Unknown('de-DE', $text)
if ($null -eq $w) { 'none' } else { 'words'; $w }
`;
const ENCODED = Buffer.from(SCRIPT, 'utf16le').toString('base64');
export const DICTIONARY_LIMIT_MS = 10_000;

/** The words of a German text that are not in the dictionary; null when there is no dictionary or it did not answer. */
export function unknownGermanWords(text: string, signal?: AbortSignal): Promise<string[] | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    let out = ''; let settled = false; const done = (v: string[] | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], signal });
    const timer = setTimeout(() => { child.kill(); done(null); }, DICTIONARY_LIMIT_MS);
    child.stdout.setEncoding('utf8'); child.stdout.on('data', (d: string) => { out += d; });
    child.on('error', () => done(null)); child.stdin.on('error', () => undefined);
    child.on('close', (code) => { const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean); done(code === 0 && lines[0] === 'words' ? lines.slice(1) : null); });
    child.stdin.end(text, 'utf8');
  });
}

export interface GermanProof { text: string; odd: number; repaired: Array<[string, string]> }

/** One look and at most one question. The text comes back as it was when anything is missing or unsure. */
export async function proofGerman(input: {
  text: string; personWrote: string; ask: (prompt: string) => Promise<string>; unknown?: (text: string) => Promise<string[] | null>;
}): Promise<GermanProof> {
  const same = (odd = 0): GermanProof => ({ text: input.text, odd, repaired: [] });
  if (!isLongGerman(input.text)) return same();
  const look = input.unknown ?? unknownGermanWords;
  // The English lines below a German report are no German with mistakes: "Not fully verglichen: read nur in Teil" (29 December 2026).
  const lines = input.text.split('\n'); const german = lines.filter((l) => !isEnglishLine(l)).join('\n');
  const odd = oddWords((await look(onlyProse(german))) ?? [], input.personWrote);
  if (!odd.length) return same();
  const pairs = readPairs(await input.ask(oddWordsPrompt(german, odd)), odd);
  if (!pairs.length) return same(odd.length);
  const stillOdd = await look(pairs.map(([, right]) => right).join('\n'));
  if (!stillOdd) return same(odd.length);
  const bad = new Set(stillOdd);
  const good = pairs.filter(([, right]) => !right.split(' ').some((w) => bad.has(w)) && !bad.has(right));
  return { text: lines.map((l) => (isEnglishLine(l) ? l : putRight(l, good))).join('\n'), odd: odd.length, repaired: good };
}
