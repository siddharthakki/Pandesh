/**
 * "What is using my disk?" One scan with a clock. The old one asked PowerShell for every file, ran into its limit of two minutes on C:\Users and gave
 * nothing back; the person waited 170 s for an answer without a single size (packaged app, 27 Dec 2026). This one walks in parallel, gives what it
 * has when the time is up, says which sizes are still growing, and looks one level into the biggest folders: on most PCs everything is in one of them.
 * Links to other folders are not followed, so nothing is counted twice.
 */
export const SCAN_SECONDS = 25;
const SOURCE = `
using System; using System.Collections.Generic; using System.IO; using System.Linq; using System.Threading; using System.Threading.Tasks;
public static class PandeshSizes {
  class Item { public string Top; public string Path; public long Bytes; public bool Whole; public bool Begun; }
  static bool Link(FileSystemInfo i) { return (i.Attributes & FileAttributes.ReparsePoint) != 0; }
  static List<FileSystemInfo> In(string p, ref int closed) { try { return new DirectoryInfo(p).EnumerateFileSystemInfos().ToList(); } catch { Interlocked.Increment(ref closed); return new List<FileSystemInfo>(); } }
  public static string[] Run(string root, int ms) {
    var end = Environment.TickCount + ms; int closed = 0; var items = new List<Item>();
    foreach (var top in In(root, ref closed)) {
      if (!(top is DirectoryInfo)) { items.Add(new Item { Top = "", Path = "", Bytes = ((FileInfo)top).Length, Whole = true, Begun = true }); continue; }
      if (Link(top)) continue; long here = 0;
      foreach (var sub in In(top.FullName, ref closed)) { if (sub is FileInfo) here += ((FileInfo)sub).Length; else if (!Link(sub)) items.Add(new Item { Top = top.FullName, Path = sub.FullName }); }
      items.Add(new Item { Top = top.FullName, Path = "", Bytes = here, Whole = true, Begun = true });
    }
    Parallel.ForEach(items.Where(i => !i.Whole), new ParallelOptions { MaxDegreeOfParallelism = 8 }, item => {
      if (Environment.TickCount > end) return; item.Begun = true; var todo = new Stack<string>(); todo.Push(item.Path);
      while (todo.Count > 0) { if (Environment.TickCount > end) return; foreach (var e in In(todo.Pop(), ref closed)) { try { if (e is FileInfo) item.Bytes += ((FileInfo)e).Length; else if (!Link(e)) todo.Push(e.FullName); } catch { } } }
      item.Whole = true;
    });
    return items.Select(i => string.Join("|", new string[] { i.Whole ? "1" : i.Begun ? "0" : "-", i.Bytes.ToString(), i.Top, i.Path })).Concat(new[] { "closed|" + closed }).ToArray();
  }
}`;

export function folderSizesScript(quotedRoot: string, seconds = SCAN_SECONDS): string {
  return `$ErrorActionPreference = 'Stop'; $root = ${quotedRoot}; if (-not (Test-Path -LiteralPath $root -PathType Container)) { 'NOT_A_FOLDER'; exit 0 }; [Console]::OutputEncoding = [Text.Encoding]::UTF8; Add-Type -TypeDefinition @'${SOURCE}\n'@\n; $r = [PandeshSizes]::Run($root, ${seconds * 1000}); `
    // Only what is told is handed over: each folder's sum, and the biggest places inside the biggest.
    + `$g = @{}; $c = 0; foreach ($l in $r) { $p = $l.Split('|'); if ($p[0] -eq 'closed') { $c = [int]$p[1]; continue }; $k = $p[2]; if (-not $g.ContainsKey($k)) { $g[$k] = [pscustomobject]@{ F = $k; B = [long]0; W = $true; I = New-Object System.Collections.ArrayList } }; $g[$k].B += [long]$p[1]; if ($p[0] -ne '1') { $g[$k].W = $false }; if ($p[3]) { [void]$g[$k].I.Add([pscustomobject]@{ F = $p[3]; B = [long]$p[1]; W = $p[0] }) } }; `
    + `$rows = @($g.Values | Sort-Object B -Descending | ForEach-Object { [pscustomobject]@{ F = $_.F; B = $_.B; W = $_.W; I = @($_.I | Sort-Object B -Descending | Select-Object -First 4) } }); [pscustomobject]@{ closed = $c; rows = $rows } | ConvertTo-Json -Compress -Depth 5`;
}

interface Row { F: string; B: number; W: boolean; I: Array<{ F: string; B: number; W: string }> }
const gb = (b: number) => (b >= 0.995 * 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);

/** The text of the tool; null when the scan gave nothing that can be read. */
export function folderSizesText(json: string, root: string, top: number, seconds = SCAN_SECONDS): string | null {
  let said: { closed: number; rows: Row[] }; try { said = JSON.parse(json) as typeof said; if (!Array.isArray(said.rows)) return null; } catch { return null; }
  const folders = said.rows.filter((r) => r.F); const loose = said.rows.find((r) => !r.F); const open = folders.some((r) => !r.W);
  if (!said.rows.length && said.closed) return `${root} could not be opened: it belongs to Windows or to another user. Its size is not known.`;
  const lines = folders.slice(0, top).flatMap((r, i) => [`${r.W ? '' : 'at least '}${gb(r.B)}  ${r.F}`, ...(i < 3 ? r.I.filter((x) => x.B > 50 * 2 ** 20).map((x) => `    ${x.W === '1' ? '' : 'at least '}${gb(x.B)}  ${x.F}`) : [])]);
  const total = folders.reduce((n, r) => n + r.B, loose?.B ?? 0);
  return [...(lines.length ? lines : ['(no subfolders)']), ...(loose && loose.B > 2 ** 20 ? [`${gb(loose.B)}  files directly in ${root}`] : []), `Together ${open ? 'at least ' : ''}${gb(total)}${folders.length > top ? `, ${folders.length - top} smaller folders are not listed` : ''}.`,
    ...(open ? [`The time for one scan (${seconds} s) was up: a size with "at least" is not finished. Tell these numbers as they are; for one folder exactly, ask for that folder.`] : []),
    ...(said.closed ? [`${said.closed} folders could not be opened (they belong to Windows or another user) and are not in the sums.`] : [])].join('\n');
}
