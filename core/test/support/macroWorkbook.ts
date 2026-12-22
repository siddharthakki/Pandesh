import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import { createSanitizedChildEnvironment } from '../../security/childEnvironment';

/**
 * A workbook with a REAL VBA project, built from source (MS-OVBA), because Excel does not let a program write VBA unless the person
 * switched that on. Its macros are harmless: opening, saving and changing it each append one word to the marker file.
 * Windows only: Windows itself writes the OLE container.
 */
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const ansi = (s: string) => Buffer.from(s, 'latin1');
const wide = (s: string) => Buffer.from(s, 'utf16le');
const rec = (id: number, data: Buffer) => Buffer.concat([u16(id), u32(data.length), data]);
const NONE = Buffer.alloc(0);

/** The VBA compression container, with literals only: valid, just not small. */
function container(raw: Buffer): Buffer {
  if (raw.length > 3600) throw new Error('one chunk holds 3,600 bytes here');
  const parts: Buffer[] = [];
  for (let i = 0; i < raw.length; i += 8) parts.push(Buffer.from([0]), raw.subarray(i, i + 8));
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([1]), u16((body.length - 1) | 0xb000), body]);
}

const OLE_SCRIPT = String.raw`param([string]$Parts, [string]$Target)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System; using System.IO; using System.Runtime.InteropServices; using System.Runtime.InteropServices.ComTypes;
[ComImport, Guid("0000000b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IStg {
  void CreateStream([MarshalAs(UnmanagedType.LPWStr)] string n, uint mode, uint r1, uint r2, out IStream s);
  void OpenStream([MarshalAs(UnmanagedType.LPWStr)] string n, IntPtr r1, uint mode, uint r2, out IStream s);
  void CreateStorage([MarshalAs(UnmanagedType.LPWStr)] string n, uint mode, uint r1, uint r2, out IStg s);
  void OpenStorage([MarshalAs(UnmanagedType.LPWStr)] string n, IStg p, uint mode, IntPtr ex, uint r, out IStg s);
  void CopyTo(uint c, IntPtr ex, IntPtr sn, IStg d);
  void MoveElementTo([MarshalAs(UnmanagedType.LPWStr)] string n, IStg d, [MarshalAs(UnmanagedType.LPWStr)] string nn, uint f);
  void Commit(uint f);
}
public static class Ole {
  [DllImport("ole32.dll", PreserveSig = false)] static extern void StgCreateDocfile([MarshalAs(UnmanagedType.LPWStr)] string n, uint mode, uint r, out IStg s);
  public static void Build(string dir, string target) {
    const uint M = 0x1012; // create, read-write, exclusive
    IStg root; StgCreateDocfile(target, M, 0, out root); IStg vba; root.CreateStorage("VBA", M, 0, 0, out vba);
    foreach (var f in Directory.GetFiles(dir)) {
      var n = Path.GetFileName(f); var inVba = n.StartsWith("VBA~"); IStream s;
      (inVba ? vba : root).CreateStream(inVba ? n.Substring(4) : n, M, 0, 0, out s);
      var b = File.ReadAllBytes(f); s.Write(b, b.Length, IntPtr.Zero); Marshal.ReleaseComObject(s);
    }
    vba.Commit(0); Marshal.ReleaseComObject(vba); root.Commit(0); Marshal.ReleaseComObject(root);
  }
}
'@
[Ole]::Build($Parts, $Target)
`;

/** The person's real folders: the test setup points APPDATA at an empty one, which to Office is a person who never used it. */
export function officeEnv(): NodeJS.ProcessEnv {
  const home = path.join(os.homedir(), 'AppData');
  return { ...createSanitizedChildEnvironment(), APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local') };
}

function runPowerShell(script: string, args: string[]): string {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: officeEnv() });
  if (r.status !== 0) throw new Error(`${path.basename(script)}: ${r.stderr || r.stdout}`);
  return r.stdout;
}

/** dir/macro.xlsm: sheet Orders (Date, Item, Quantity, a SUM under it). Returns the file and the marker its macros write. */
export async function buildMacroWorkbook(dir: string): Promise<{ file: string; marker: string }> {
  const marker = path.join(dir, 'MACRO-RAN.txt'); const file = path.join(dir, 'macro.xlsm');
  const mark = (what: string) => `    Dim f As Integer\r\n    f = FreeFile\r\n    Open "${marker}" For Append As #f\r\n    Print #f, "${what}"\r\n    Close #f\r\n`;
  const doc = (name: string, base: string) => `Attribute VB_Name = "${name}"\r\nAttribute VB_Base = "0{${base}-0000-0000-C000-000000000046}"\r\nAttribute VB_GlobalNameSpace = False\r\nAttribute VB_Creatable = False\r\nAttribute VB_PredeclaredId = True\r\nAttribute VB_Exposed = True\r\nAttribute VB_TemplateDerived = False\r\nAttribute VB_Customizable = True\r\n`;
  const modules = [
    { name: 'ThisWorkbook', doc: true, source: `${doc('ThisWorkbook', '00020819')}Private Sub Workbook_Open()\r\n${mark('open')}End Sub\r\nPrivate Sub Workbook_BeforeSave(ByVal SaveAsUI As Boolean, Cancel As Boolean)\r\n${mark('save')}End Sub\r\n` },
    { name: 'Sheet1', doc: true, source: `${doc('Sheet1', '00020820')}Private Sub Worksheet_Change(ByVal Target As Range)\r\n${mark('change')}End Sub\r\n` },
    { name: 'Module1', doc: false, source: 'Attribute VB_Name = "Module1"\r\nPublic Function TwoTimes(x As Double) As Double\r\n    TwoTimes = x * 2\r\nEnd Function\r\n' },
  ];
  const library = (name: string, id: string) => Buffer.concat([rec(0x16, ansi(name)), rec(0x3e, wide(name)), rec(0x0d, Buffer.concat([u32(id.length), ansi(id), u32(0), u16(0)]))]);
  const project = Buffer.concat([
    rec(1, u32(3)), rec(2, u32(0x409)), rec(0x14, u32(0x409)), rec(3, u16(1252)), rec(4, ansi('VBAProject')), rec(5, NONE), rec(0x40, NONE), rec(6, NONE), rec(0x3d, NONE), rec(7, u32(0)), rec(8, u32(0)),
    Buffer.concat([u16(9), u32(4), u32(1), u16(1)]), rec(0x0c, NONE), rec(0x3c, NONE),
    library('VBA', '*\\G{000204EF-0000-0000-C000-000000000046}#4.2#9#C:\\PROGRA~1\\COMMON~1\\MICROS~1\\VBA\\VBA7.1\\VBE7.DLL#Visual Basic For Applications'),
    library('Excel', '*\\G{00020813-0000-0000-C000-000000000046}#1.9#0#C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE#Microsoft Excel 16.0 Object Library'),
    library('stdole', '*\\G{00020430-0000-0000-C000-000000000046}#2.0#0#C:\\Windows\\System32\\stdole2.tlb#OLE Automation'),
    rec(0x0f, u16(modules.length)), rec(0x13, u16(0xffff)),
    ...modules.map((m) => Buffer.concat([rec(0x19, ansi(m.name)), rec(0x47, wide(m.name)), rec(0x1a, ansi(m.name)), rec(0x32, wide(m.name)), rec(0x1c, NONE), rec(0x48, NONE), rec(0x31, u32(0)), rec(0x1e, u32(0)), rec(0x2c, u16(0xffff)), rec(m.doc ? 0x22 : 0x21, NONE), rec(0x2b, NONE)])),
    rec(0x10, NONE),
  ]);
  // CMG, DPB and GC are the unprotected values of the example in the MS-OVBA specification; they belong to this ID.
  const text = `ID="{917DED54-440B-4FD1-A5C1-74ACF261E600}"\r\n${modules.map((m) => (m.doc ? `Document=${m.name}/&H00000000` : `Module=${m.name}`)).join('\r\n')}\r\nName="VBAProject"\r\nHelpContextID="0"\r\nVersionCompatible32="393222000"\r\nCMG="0705D8E3D8EDDBF1DBF1DBF1DBF1"\r\nDPB="0E0CD1ECDFF4E7F5E7F5E7"\r\nGC="1517CAF1D6F9D7F9D706"\r\n\r\n[Host Extender Info]\r\n&H00000001={3832D640-CF90-11CF-8E43-00A0C911005A};VBE;&H00000000\r\n`;
  const parts = path.join(dir, 'vba-parts'); fs.mkdirSync(parts, { recursive: true });
  fs.writeFileSync(path.join(parts, 'PROJECT'), ansi(text));
  fs.writeFileSync(path.join(parts, 'VBA~_VBA_PROJECT'), Buffer.from([0xcc, 0x61, 0xff, 0xff, 0, 0, 0]));
  fs.writeFileSync(path.join(parts, 'VBA~dir'), container(project));
  for (const m of modules) fs.writeFileSync(path.join(parts, `VBA~${m.name}`), container(ansi(m.source)));
  const script = path.join(dir, 'ole.ps1'); const bin = path.join(dir, 'vbaProject.bin');
  fs.writeFileSync(script, OLE_SCRIPT); runPowerShell(script, [parts, bin]);

  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet('Orders');
  s.addRows([['Date', 'Item', 'Quantity'], ['2026-03-05', 'Lamp', 4], ['2026-03-12', 'Kettle', 7]]); s.getCell('B4').value = 'Total'; s.getCell('C4').value = { formula: 'SUM(C2:C3)', result: 11 };
  const zip = await JSZip.loadAsync(await wb.xlsx.writeBuffer() as ArrayBuffer);
  const edit = async (name: string, change: (xml: string) => string) => {
    const xml = await zip.file(name)!.async('string'); const next = change(xml);
    if (next === xml) throw new Error(`${name} is not as expected`);
    zip.file(name, next);
  };
  zip.file('xl/vbaProject.bin', fs.readFileSync(bin));
  await edit('[Content_Types].xml', (x) => x.replace('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml', 'application/vnd.ms-excel.sheet.macroEnabled.main+xml').replace('</Types>', '<Override PartName="/xl/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>'));
  await edit('xl/_rels/workbook.xml.rels', (x) => x.replace('</Relationships>', '<Relationship Id="rIdVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>'));
  await edit('xl/workbook.xml', (x) => (/<workbookPr/.test(x) ? x.replace('<workbookPr', '<workbookPr codeName="ThisWorkbook"') : x.replace(/<(?=bookViews|sheets)/, '<workbookPr codeName="ThisWorkbook"/><')));
  await edit('xl/worksheets/sheet1.xml', (x) => (/<sheetPr/.test(x) ? x.replace('<sheetPr', '<sheetPr codeName="Sheet1"') : x.replace(/(<worksheet[^>]*>)/, '$1<sheetPr codeName="Sheet1"/>')));
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return { file, marker };
}

/** Opens the file in a hidden Excel of its own WITHOUT Pandesh's switch: the control that proves the macros are real. */
export function openInExcelWithMacros(dir: string, file: string): void {
  const script = path.join(dir, 'control.ps1');
  fs.writeFileSync(script, String.raw`param([string]$File)
$x = New-Object -ComObject Excel.Application; $x.DisplayAlerts = $false
try { $wb = $x.Workbooks.Open($File, 0, $true); $wb.Close($false) } finally { $x.Quit(); [void][Runtime.InteropServices.Marshal]::ReleaseComObject($x); $wb = $null; [GC]::Collect(); [GC]::WaitForPendingFinalizers() }
`);
  runPowerShell(script, [file]);
}
/** Whether the person has Excel open: then the live test does not run. */
export const excelIsRunning = (): boolean => /EXCEL\.EXE/i.test(spawnSync('tasklist', ['/FI', 'IMAGENAME eq EXCEL.EXE'], { encoding: 'utf8', windowsHide: true }).stdout ?? '');
export async function vbaOf(file: string): Promise<Buffer | null> {
  const part = (await JSZip.loadAsync(fs.readFileSync(file))).file('xl/vbaProject.bin');
  return part ? part.async('nodebuffer') : null;
}
