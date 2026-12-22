/**
 * Windows controls: master volume and mute, monitor brightness, media keys, and playing media (a local file or the first
 * YouTube result), each read back after the change.
 *
 * Live acceptance VOL1-3, MON1-2 and MEDIA1-3 (2026-12-07, b295) failed because chat had no tool for any of them: the
 * model either said it could not, or reported nothing changed. Here each tool changes the setting through the Windows
 * API itself (Core Audio, DDC/CI monitor control with a WMI fallback for laptop panels, the media keys) and reads it
 * back; play_media counts as done only when a new audio session is actually producing sound.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import type { GovernedCapabilityAdapter } from './governedCapability';
import type { ToolExecutionResult } from './toolRunner';
import { createSanitizedChildEnvironment } from '../security/childEnvironment';

export interface AudioSession { pid: number; name: string; peak: number; state: number }
export interface AudioState { volume: number; mute: boolean; masterPeak?: number; sessions?: AudioSession[] }
export interface BrightnessState { monitors: Array<{ name: string; brightness: number; ok: boolean }>; via: 'ddc' | 'wmi' | 'none' }

/** The Windows side, injectable for tests. */
export interface WindowsControlsHost {
  audio(cmd: 'get' | 'set' | 'mute' | 'unmute' | 'peaks', value?: number, seconds?: number): AudioState;
  brightness(cmd: 'get' | 'set', value?: number): BrightnessState;
  mediaKey(key: MediaKey): void;
  open(target: string): void;
  findFirstYouTube(query: string, signal?: AbortSignal): Promise<{ id: string; title: string } | null>;
  sleep(ms: number): Promise<void>;
  /** The change with the reading before and after it in ONE PowerShell run, off Core's main thread. Without it, one run per step. */
  changeAudio?(cmd: 'set' | 'step' | 'mute' | 'unmute', value?: number): Promise<{ before: AudioState; after: AudioState }>;
  /** Same for a media key; `want` presses it only when that changes something (pause while sound plays, play while silent). */
  pressMediaKey?(key: MediaKey, want: 'any' | 'pause' | 'play'): Promise<{ before: AudioState; after: AudioState; sent: boolean }>;
}

export type MediaKey = 'play_pause' | 'next' | 'previous' | 'stop';
const VK: Record<MediaKey, number> = { play_pause: 0xb3, next: 0xb0, previous: 0xb1, stop: 0xb2 };
const MEDIA_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus|wma|mp4|mkv|avi|mov|webm|wmv|m4v)$/i;

const SCRIPT = String.raw`param([string]$Cmd = 'vol-get', [double]$Value = 0, [int]$Seconds = 2, [string]$Want = 'any')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Diagnostics; using System.Globalization;
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] public class PdMMDevEnumCom {}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdMMDevEnum { int EnumAudioEndpoints(int a, int b, out IntPtr c); int GetDefaultAudioEndpoint(int flow, int role, out IPdMMDev dev); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdMMDev { int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdEpVol {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p); int GetChannelCount(out uint n);
  int SetMasterVolumeLevel(float v, ref Guid c); int SetMasterVolumeLevelScalar(float v, ref Guid c);
  int GetMasterVolumeLevel(out float v); int GetMasterVolumeLevelScalar(out float v);
  int SetChannelVolumeLevel(uint ch, float v, ref Guid c); int SetChannelVolumeLevelScalar(uint ch, float v, ref Guid c);
  int GetChannelVolumeLevel(uint ch, out float v); int GetChannelVolumeLevelScalar(uint ch, out float v);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid c); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdMeter { int GetPeakValue(out float v); }
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdSessMgr2 { int GetAudioSessionControl(IntPtr a, uint b, out IntPtr c); int GetSimpleAudioVolume(IntPtr a, uint b, out IntPtr c); int GetSessionEnumerator(out IPdSessEnum e); }
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdSessEnum { int GetCount(out int n); int GetSession(int i, out IPdSessCtl2 s); }
[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPdSessCtl2 {
  int GetState(out int s); int p1(); int p2(); int p3(); int p4(); int p5(); int p6(); int p7(); int p8(); int p9(); int p10();
  int GetProcessId(out uint pid);
}
public static class PdWin {
  static string F(double v) { return v.ToString("0.####", CultureInfo.InvariantCulture); }
  static IPdMMDev Dev() { var e = (IPdMMDevEnum)new PdMMDevEnumCom(); IPdMMDev d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d)); return d; }
  static object Act(IPdMMDev d, string iid) { object o; Guid g = new Guid(iid); Marshal.ThrowExceptionForHR(d.Activate(ref g, 23, IntPtr.Zero, out o)); return o; }
  public static string Audio(string cmd, double val, int secs) {
    var d = Dev(); var vol = (IPdEpVol)Act(d, "5CDF2C82-841E-4546-9722-0CF74078229A"); Guid ctx = Guid.Empty;
    if (cmd == "vol-set") Marshal.ThrowExceptionForHR(vol.SetMasterVolumeLevelScalar((float)Math.Max(0, Math.Min(1, val)), ref ctx));
    if (cmd == "vol-mute") Marshal.ThrowExceptionForHR(vol.SetMute(true, ref ctx));
    if (cmd == "vol-unmute") Marshal.ThrowExceptionForHR(vol.SetMute(false, ref ctx));
    Thread.Sleep(cmd == "vol-get" || cmd == "vol-peaks" ? 0 : 150);
    float v; bool m; vol.GetMasterVolumeLevelScalar(out v); vol.GetMute(out m);
    var sb = new StringBuilder("{\"volume\":" + F(v) + ",\"mute\":" + (m ? "true" : "false"));
    if (cmd == "vol-peaks") {
      var meter = (IPdMeter)Act(d, "C02216F6-8C67-4B5B-9D00-D008E73E0064"); var mgr = (IPdSessMgr2)Act(d, "77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
      float masterMax = 0; var max = new Dictionary<uint, float>(); var state = new Dictionary<uint, int>();
      for (int i = 0; i < Math.Max(1, secs * 10); i++) {
        float mp; meter.GetPeakValue(out mp); if (mp > masterMax) masterMax = mp;
        IPdSessEnum en; mgr.GetSessionEnumerator(out en); int c; en.GetCount(out c);
        for (int k = 0; k < c; k++) {
          IPdSessCtl2 s; en.GetSession(k, out s); uint pid; s.GetProcessId(out pid); int st; s.GetState(out st);
          float pk = 0; try { ((IPdMeter)s).GetPeakValue(out pk); } catch (Exception) { }
          if (!max.ContainsKey(pid) || pk > max[pid]) max[pid] = pk; state[pid] = st;
        }
        Thread.Sleep(100);
      }
      sb.Append(",\"masterPeak\":" + F(masterMax) + ",\"sessions\":[");
      bool first = true;
      foreach (var kv in max) {
        string name = ""; try { name = Process.GetProcessById((int)kv.Key).ProcessName; } catch (Exception) { }
        if (!first) sb.Append(","); first = false;
        sb.Append("{\"pid\":" + kv.Key + ",\"name\":\"" + name.Replace("\"", "") + "\",\"peak\":" + F(kv.Value) + ",\"state\":" + state[kv.Key] + "}");
      }
      sb.Append("]");
    }
    return sb.Append("}").ToString();
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PHYS { public IntPtr h; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string desc; }
  public delegate bool MonEnum(IntPtr hMon, IntPtr hdc, IntPtr rect, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonEnum cb, IntPtr data);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMon, out uint n);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMon, uint n, [Out] PHYS[] arr);
  [DllImport("dxva2.dll")] static extern bool GetMonitorBrightness(IntPtr h, out uint min, out uint cur, out uint max);
  [DllImport("dxva2.dll")] static extern bool SetMonitorBrightness(IntPtr h, uint v);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint n, PHYS[] arr);
  public static string Brightness(bool set, int level) {
    var outp = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (hm, hdc, r, dd) => {
      uint n; if (!GetNumberOfPhysicalMonitorsFromHMONITOR(hm, out n) || n == 0) return true;
      var arr = new PHYS[n]; if (!GetPhysicalMonitorsFromHMONITOR(hm, n, arr)) return true;
      foreach (var p in arr) {
        uint mn, c, mx; bool ok = GetMonitorBrightness(p.h, out mn, out c, out mx);
        if (ok && set) {
          uint target = (uint)Math.Round(mn + (mx - mn) * Math.Max(0, Math.Min(100, level)) / 100.0);
          for (int t = 0; t < 3; t++) { if (SetMonitorBrightness(p.h, target)) break; Thread.Sleep(150); }
          Thread.Sleep(250);
          ok = GetMonitorBrightness(p.h, out mn, out c, out mx);
        }
        int pct = ok && mx > mn ? (int)Math.Round((c - mn) * 100.0 / (mx - mn)) : -1;
        outp.Add("{\"name\":\"" + (p.desc ?? "").Replace("\"", "") + "\",\"brightness\":" + pct + ",\"ok\":" + (ok ? "true" : "false") + "}");
      }
      DestroyPhysicalMonitors(n, arr); return true;
    }, IntPtr.Zero);
    return "[" + string.Join(",", outp) + "]";
  }
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static string Key(int vk) { keybd_event((byte)vk, 0, 0, UIntPtr.Zero); keybd_event((byte)vk, 0, 2, UIntPtr.Zero); return "{\"sent\":" + vk + "}"; }
}
"@
if ($Cmd -like 'change-*') {
  $b = [PdWin]::Audio('vol-get', 0, 0); $was = $b | ConvertFrom-Json; $do = $Cmd.Substring(7); $v = $Value
  if ($do -eq 'step') { $do = 'set'; $v = [Math]::Max(0, [Math]::Min(100, [Math]::Round($was.volume * 100) + $Value)) / 100 }
  $a = [PdWin]::Audio("vol-$do", $v, 0)
  if ($do -eq 'set' -and $v -gt 0 -and $was.mute -and ($Cmd -eq 'change-set' -or $Value -gt 0)) { $a = [PdWin]::Audio('vol-unmute', 0, 0) }
  '{"before":' + $b + ',"after":' + $a + '}'; exit 0
}
if ($Cmd -eq 'media') {
  $b = [PdWin]::Audio('vol-peaks', 0, 1); $plays = @(($b | ConvertFrom-Json).sessions | Where-Object { $_.pid -ne 0 -and $_.peak -gt 0.001 }).Count -gt 0
  $send = $Want -eq 'any' -or ($Want -eq 'pause' -and $plays) -or ($Want -eq 'play' -and -not $plays)
  if (-not $send) { '{"sent":false,"before":' + $b + ',"after":' + $b + '}'; exit 0 }
  [void][PdWin]::Key([int]$Value); Start-Sleep -Milliseconds 900
  '{"sent":true,"before":' + $b + ',"after":' + [PdWin]::Audio('vol-peaks', 0, 1) + '}'; exit 0
}
if ($Cmd -like 'vol-*') { [PdWin]::Audio($Cmd, $Value, $Seconds); exit 0 }
if ($Cmd -eq 'key') { [PdWin]::Key([int]$Value); exit 0 }
if ($Cmd -like 'bright-*') {
  $ddc = [PdWin]::Brightness($Cmd -eq 'bright-set', [int]$Value)
  if ($ddc -ne '[]' -and $ddc -match '"ok":true') { '{"via":"ddc","monitors":' + $ddc + '}'; exit 0 }
  $w = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $w) { '{"via":"none","monitors":' + $ddc + '}'; exit 0 }
  if ($Cmd -eq 'bright-set') {
    Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{ Timeout = 1; Brightness = [byte][Math]::Max(0, [Math]::Min(100, $Value)) } | Out-Null
    Start-Sleep -Milliseconds 300
    $w = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness | Select-Object -First 1
  }
  '{"via":"wmi","monitors":[{"name":"built-in display","brightness":' + [int]$w.CurrentBrightness + ',"ok":true}]}'
  exit 0
}
'{"error":"unknown command"}'
`;

/** CU-5: Pandesh's own browser for web media: Chrome or Edge on a separate profile in the data folder, never the user's. */
export function ownMediaBrowser(dataDir: string, exists: (p: string) => boolean = fs.existsSync): { exe: string; args: string[] } | null {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const exe = candidates.find((p) => exists(p));
  if (!exe) return null;
  return { exe, args: [`--user-data-dir=${path.join(dataDir, 'media-browser-profile')}`, '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required'] };
}

/** The real Windows host: one PowerShell script (written once into the data folder); local media opens in its default player, web media in Pandesh's own browser. */
export function windowsControlsHost(dataDir: string): WindowsControlsHost {
  const script = path.join(dataDir, 'windows-controls.ps1');
  const ensure = () => { try { if (!fs.existsSync(script) || fs.readFileSync(script, 'utf8') !== SCRIPT) fs.writeFileSync(script, SCRIPT, 'utf8'); } catch { /* reported by the call */ } };
  const ps = (cmd: string, value = 0, seconds = 2): any => {
    ensure();
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Cmd', cmd, '-Value', String(value), '-Seconds', String(seconds)],
      { windowsHide: true, encoding: 'utf8', timeout: 30_000 + seconds * 1000, env: createSanitizedChildEnvironment() });
    const line = String(r.stdout ?? '').trim().split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
    if (!line) throw new Error(`Windows did not answer (${String(r.stderr ?? r.error ?? '').trim().slice(0, 300) || `exit ${r.status}`})`);
    return JSON.parse(line);
  };
  const psAsync = (cmd: string, value: number, want = 'any'): Promise<any> => new Promise((resolve, reject) => {
    ensure();
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Cmd', cmd, '-Value', String(value), '-Want', want],
      { windowsHide: true, encoding: 'utf8', timeout: 30_000, env: createSanitizedChildEnvironment() }, (err, stdout, stderr) => {
        const line = String(stdout ?? '').trim().split(/\r?\n/).filter((l) => l.startsWith('{')).pop();
        if (!line) { reject(new Error(`Windows did not answer (${String(stderr || err?.message || '').trim().slice(0, 300) || 'no output'})`)); return; }
        try { resolve(JSON.parse(line)); } catch (e) { reject(e as Error); }
      });
  });
  return {
    changeAudio: (cmd, value = 0) => psAsync(`change-${cmd}`, value),
    pressMediaKey: (key, want) => psAsync('media', VK[key], want),
    audio: (cmd, value = 0, seconds = 2) => ps(`vol-${cmd === 'set' ? 'set' : cmd}`, value, seconds),
    brightness: (cmd, value = 0) => ps(cmd === 'set' ? 'bright-set' : 'bright-get', value),
    mediaKey: (key) => { ps('key', VK[key]); },
    open: (target) => {
      // Owner directive 2026-12-15 (CU-5): a web address never goes to the default browser (the user's own browser, tabs and
      // logins). It opens in Pandesh's own browser window, on a profile of its own in the data folder.
      if (/^https?:\/\//i.test(target)) {
        const own = ownMediaBrowser(dataDir);
        if (!own) throw new Error('Pandesh opens web videos only in a browser window of its own, which needs Google Chrome or Microsoft Edge; neither was found');
        const c = spawn(own.exe, [...own.args, target], { detached: true, stdio: 'ignore', windowsHide: false, env: createSanitizedChildEnvironment() });
        c.on('error', () => undefined); c.unref();
        return;
      }
      const c = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', target], { detached: true, stdio: 'ignore', windowsHide: true, env: createSanitizedChildEnvironment() });
      c.on('error', () => undefined); c.unref();
    },
    findFirstYouTube: async (query, signal) => {
      const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en`, { headers: { 'Accept-Language': 'en', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' }, signal });
      if (!res.ok) throw new Error(`YouTube search answered HTTP ${res.status}`);
      return firstYouTubeResult(await res.text());
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** The first real video of a YouTube results page (skips ads and shorts shelves, which carry no "videoRenderer"). */
export function firstYouTubeResult(html: string): { id: string; title: string } | null {
  const at = html.indexOf('"videoRenderer":{"videoId":"');
  if (at < 0) return null;
  const id = html.slice(at + 28, at + 39);
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const t = /"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(html.slice(at, at + 4000));
  let title = '';
  try { title = t ? JSON.parse(`"${t[1]}"`) : ''; } catch { title = t?.[1] ?? ''; }
  return { id, title };
}

const pct = (v: number) => Math.round(v * 100);
const ok = (output: string, category: string, checks: Array<{ name: string; ok: boolean; detail?: string }>): ToolExecutionResult => {
  const bad = checks.filter((c) => !c.ok);
  return { status: 'succeeded', exitCode: 0, output, resultCategory: category, verification: { ok: bad.length === 0, coversObjective: bad.length === 0, checks, ...(bad.length ? { detail: `NOT AS ASKED: ${bad.map((c) => c.name).join('; ')}` } : {}) } };
};
const failure = (output: string, category: string): ToolExecutionResult => ({ status: 'failed', exitCode: 1, output, resultCategory: category });
const num = (v: unknown): number | null => { const n = typeof v === 'string' ? Number(v.replace('%', '').trim()) : typeof v === 'number' ? v : NaN; return Number.isFinite(n) ? n : null; };
/** A level the model may send as 0..100 or as 0..1. */
const level = (v: unknown): number | null => { const n = num(v); if (n == null) return null; return Math.max(0, Math.min(100, n > 0 && n <= 1 && !Number.isInteger(n) ? n * 100 : n)); };
/** Sessions producing sound, by pid. */
export const playingPids = (s: AudioState): Set<number> => new Set((s.sessions ?? []).filter((x) => x.peak > 0.001 && x.pid !== 0).map((x) => x.pid));

export function createWindowsControlsCapabilityAdapter(options: { dataDir: string; host?: WindowsControlsHost; platform?: string }): GovernedCapabilityAdapter {
  const onWindows = (options.platform ?? process.platform) === 'win32';
  let host: WindowsControlsHost | null = options.host ?? null;
  const h = () => (host ??= windowsControlsHost(options.dataDir));

  const volumeReport = (before: AudioState, after: AudioState, checks: Array<{ name: string; ok: boolean; detail?: string }>) =>
    ok(`Volume ${pct(before.volume)}%${before.mute ? ' (muted)' : ''} -> ${pct(after.volume)}%${after.mute ? ' (muted)' : ''}, read back from Windows.`, 'volume_set', checks);

  const volume = async (args: Record<string, unknown>): Promise<ToolExecutionResult> => {
    const action = String(args.action ?? (args.level != null ? 'set' : 'get')).toLowerCase();
    const change = h().changeAudio;
    const known = action === 'mute' || action === 'unmute' || action === 'up' || action === 'down' || (action === 'set' && level(args.level) != null);
    if (change && known && args.keepMute !== true) {
      const by = level(args.step) ?? 10;
      const r = action === 'set' ? await change('set', Math.round(level(args.level)!) / 100)
        : action === 'up' || action === 'down' ? await change('step', action === 'up' ? by : -by) : await change(action as 'mute' | 'unmute');
      if (action === 'mute' || action === 'unmute') return volumeReport(r.before, r.after, [{ name: action === 'mute' ? 'sound is muted' : 'sound is not muted', ok: r.after.mute === (action === 'mute'), detail: `mute ${r.before.mute} -> ${r.after.mute}` }]);
      const want = Math.max(0, Math.min(100, Math.round(action === 'set' ? level(args.level)! : pct(r.before.volume) + (action === 'up' ? by : -by))));
      return volumeReport(r.before, r.after, [{ name: `volume is ${want}%`, ok: Math.abs(pct(r.after.volume) - want) <= 1, detail: `${pct(r.before.volume)}% -> ${pct(r.after.volume)}%` }]);
    }
    const before = h().audio('get');
    const step = level(args.step) ?? 10;
    let after: AudioState; const checks: Array<{ name: string; ok: boolean; detail?: string }> = [];
    if (action === 'get') return ok(`Volume ${pct(before.volume)}%${before.mute ? ', muted' : ''}.`, 'volume_read', []);
    if (action === 'mute' || action === 'unmute') {
      after = h().audio(action);
      checks.push({ name: action === 'mute' ? 'sound is muted' : 'sound is not muted', ok: after.mute === (action === 'mute'), detail: `mute ${before.mute} -> ${after.mute}` });
    } else {
      const target = action === 'set' ? level(args.level) : action === 'up' ? pct(before.volume) + step : action === 'down' ? pct(before.volume) - step : null;
      if (target == null) return failure(action === 'set' ? 'Give level (0-100) for action "set".' : `Unknown action "${action}": use get, set, up, down, mute or unmute.`, 'invalid_arguments');
      const want = Math.max(0, Math.min(100, Math.round(target)));
      after = h().audio('set', want / 100);
      // Changing the level of a muted device leaves it silent; "turn it up" means the person wants to hear it.
      if (after.mute && (action === 'up' || (action === 'set' && want > 0)) && args.keepMute !== true) after = h().audio('unmute');
      checks.push({ name: `volume is ${want}%`, ok: Math.abs(pct(after.volume) - want) <= 1, detail: `${pct(before.volume)}% -> ${pct(after.volume)}%` });
    }
    return volumeReport(before, after, checks);
  };

  const brightness = (args: Record<string, unknown>): ToolExecutionResult => {
    const action = String(args.action ?? (args.level != null ? 'set' : 'get')).toLowerCase();
    const before = h().brightness('get');
    const readable = before.monitors.filter((m) => m.ok && m.brightness >= 0);
    if (before.via === 'none' || !readable.length) return failure('This PC\'s screens do not accept brightness changes from software (no DDC/CI monitor control and no built-in panel). Use the buttons on the monitor.', 'brightness_unavailable');
    const show = (s: BrightnessState) => s.monitors.filter((m) => m.ok).map((m) => `${m.name} ${m.brightness}%`).join(', ');
    if (action === 'get') return ok(`Brightness: ${show(before)}.`, 'brightness_read', []);
    const step = level(args.step) ?? 20;
    const base = readable[0].brightness;
    const target = action === 'set' ? level(args.level) : action === 'up' ? base + step : action === 'down' ? base - step : null;
    if (target == null) return failure(action === 'set' ? 'Give level (0-100) for action "set".' : `Unknown action "${action}": use get, set, up or down.`, 'invalid_arguments');
    const want = Math.max(0, Math.min(100, Math.round(target)));
    const after = h().brightness('set', want);
    const checks = after.monitors.filter((m) => m.ok).map((m) => ({ name: `${m.name} brightness is ${want}%`, ok: Math.abs(m.brightness - want) <= 2, detail: `-> ${m.brightness}%` }));
    if (!checks.length) checks.push({ name: `brightness is ${want}%`, ok: false, detail: 'the monitor did not answer after the change' });
    return ok(`Brightness ${show(before)} -> ${show(after)} (read back from the monitor${after.via === 'ddc' ? ' over DDC/CI' : ''}).`, 'brightness_set', checks);
  };

  const describePlaying = (s: AudioState, only?: Set<number>) => (s.sessions ?? []).filter((x) => x.peak > 0.001 && x.pid !== 0 && (!only || only.has(x.pid))).map((x) => `${x.name || 'pid ' + x.pid}`).join(', ');

  const mediaKey = async (args: Record<string, unknown>): Promise<ToolExecutionResult> => {
    const key = String(args.key ?? args.action ?? '').toLowerCase().replace(/[\s/-]+/g, '_') as MediaKey;
    const k: MediaKey | undefined = key in VK ? key : (({ play: 'play_pause', pause: 'play_pause', resume: 'play_pause', skip: 'next', prev: 'previous', back: 'previous' } as Record<string, MediaKey>)[key]);
    if (!k) return failure('key must be pause, play, play_pause, next, previous or stop.', 'invalid_arguments');
    // One key both pauses and plays. Asked to pause while nothing plays, pressing it would start something (and the reverse).
    const want = key as string === 'pause' ? 'pause' : key as string === 'play' || key as string === 'resume' ? 'play' : 'any';
    const press = h().pressMediaKey;
    let before: AudioState; let after: AudioState; let sent = true;
    if (press) ({ before, after, sent } = await press(k, want));
    else {
      before = h().audio('peaks', 0, 1);
      sent = want === 'any' || (want === 'pause') === (playingPids(before).size > 0);
      if (sent) { h().mediaKey(k); await h().sleep(1200); }
      after = sent ? h().audio('peaks', 0, 2) : before;
    }
    if (!sent) return ok(want === 'pause' ? 'Nothing is playing, so there was nothing to pause. No key was pressed.' : `${describePlaying(before)} is already playing. No key was pressed.`, 'media_key', []);
    const was = describePlaying(before); const now = describePlaying(after);
    return ok(`Sent the ${k.replace('_', '/')} media key. Playing before: ${was || 'nothing'}; playing now: ${now || 'nothing'}.`, 'media_key', []);
  };

  const playMedia = async (args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolExecutionResult> => {
    const file = typeof args.file === 'string' && args.file.trim() ? args.file.trim() : null;
    const query = typeof args.query === 'string' && args.query.trim() ? args.query.trim() : null;
    if (!file && !query) return failure('Give file (a music or video file on this PC) or query (what to search for and play on YouTube).', 'invalid_arguments');
    let what: string;
    if (file) {
      if (!MEDIA_EXT.test(file)) return failure(`${file} is not a music or video file.`, 'invalid_arguments');
      if (!fs.existsSync(file)) return failure(`${file} does not exist.`, 'not_found');
      what = file;
    } else {
      let hit: { id: string; title: string } | null;
      try { hit = await h().findFirstYouTube(query!, signal); } catch (e) { return failure(`YouTube search failed: ${(e as Error).message}`, 'media_search_failed'); }
      if (!hit) return failure(`YouTube found no video for "${query}".`, 'not_found');
      what = `https://www.youtube.com/watch?v=${hit.id}`;
      if (hit.title) what += ` ("${hit.title}")`;
    }
    const base = h().audio('peaks', 0, 1);
    const basePlaying = playingPids(base);
    try { h().open(file ?? what.split(' ')[0]); } catch (e) { return failure((e as Error).message, 'media_browser_unavailable'); }
    let after = base; let fresh = new Set<number>();
    const poll = async (rounds: number) => {
      for (let i = 0; i < rounds && !fresh.size; i++) {
        if (signal?.aborted) return;
        await h().sleep(i === 0 ? 2500 : 1000);
        after = h().audio('peaks', 0, 2);
        fresh = new Set([...playingPids(after)].filter((p) => !basePlaying.has(p)));
      }
    };
    await poll(6);
    let nudged = false;
    // A browser tab opened from outside may wait for a gesture before it plays; the play/pause key is one, and it is safe
    // only when nothing else is playing (it would pause that instead).
    if (!fresh.size && !file && basePlaying.size === 0) { h().mediaKey('play_pause'); nudged = true; await poll(4); }
    const vol = `${pct(after.volume)}%${after.mute ? ', muted' : ''}`;
    const quiet = after.mute || after.volume < 0.05 ? ` The volume is ${vol}, so it may be hard to hear; say if it should be turned up.` : '';
    const playing = fresh.size > 0;
    const checks = [{ name: 'sound is playing', ok: playing, detail: playing ? `new audio from ${describePlaying(after, fresh)}` : `no new audio session after ${nudged ? 'opening it and pressing play' : 'opening it'}` }];
    return ok(playing
      ? `Playing ${what}: ${describePlaying(after, fresh)} is producing sound (Windows audio meter). Volume ${vol}.${quiet}`
      : `Opened ${what}, but Windows hears no sound from it yet${nudged ? ' (play was pressed once)' : ''}. It may be paused or waiting for a click.`, playing ? 'media_playing' : 'media_opened_silent', checks);
  };

  return {
    id: 'windows-controls',
    definitions: () => [
      {
        name: 'windows_volume',
        description: 'Change or read this PC\'s master volume: action get | set (level 0-100) | up | down (step, default 10 points) | mute | unmute. Turning up or setting a level also unmutes. The new level is read back from Windows.',
        parameters: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'set', 'up', 'down', 'mute', 'unmute'] }, level: { type: 'number', description: 'Percent, 0-100, for set.' }, step: { type: 'number', description: 'Points for up/down; "a bit" = 10, "a lot" = 30.' } }, required: ['action'] },
      },
      {
        name: 'windows_brightness',
        description: 'Change or read screen brightness: action get | set (level 0-100) | up | down (step, default 20 points). Works on monitors with DDC/CI and on laptop panels; read back from the monitor.',
        parameters: { type: 'object', properties: { action: { type: 'string', enum: ['get', 'set', 'up', 'down'] }, level: { type: 'number' }, step: { type: 'number' } }, required: ['action'] },
      },
      {
        name: 'windows_media_key',
        description: 'Press a media key for whatever is playing (Spotify, a browser video, Media Player): key pause | play | play_pause | next | previous | stop. pause does nothing when nothing plays, and play nothing when something does. Reports what was playing before and after.',
        parameters: { type: 'object', properties: { key: { type: 'string', enum: ['pause', 'play', 'play_pause', 'next', 'previous', 'stop'] } }, required: ['key'] },
      },
      {
        name: 'play_media',
        description: 'Play music or a video: file = a music/video file on this PC (opens in its default player), or query = what to search on YouTube; the first video result opens in a browser window of Pandesh (its own profile, never the browser or logins of the user). Done only when Windows hears new sound from it (audio meter). For "play some music" with nothing named, pick a fitting query such as "relaxing instrumental music".',
        parameters: { type: 'object', properties: { query: { type: 'string' }, file: { type: 'string' } }, required: [] },
      },
    ],
    classify: (toolName) => (toolName === 'windows_volume' || toolName === 'windows_brightness' || toolName === 'windows_media_key' || toolName === 'play_media' ? 'consequential' : 'read_only'),
    health: () => (onWindows ? { state: 'available', checkedAt: new Date().toISOString() } : { state: 'unavailable', reason: 'Windows controls need Windows', checkedAt: new Date().toISOString() }),
    replayable: () => false,
    run: async (call, ctx) => {
      if (!onWindows) return failure('Windows controls need Windows.', 'capability_unavailable');
      const args = (call.arguments ?? {}) as Record<string, unknown>;
      try {
        switch (call.name) {
          case 'windows_volume': return await volume(args);
          case 'windows_brightness': return brightness(args);
          case 'windows_media_key': return await mediaKey(args);
          case 'play_media': return await playMedia(args, ctx?.signal);
          default: return failure(`unknown tool '${call.name}'`, 'invalid_arguments');
        }
      } catch (e) {
        return failure(`Windows did not do it: ${(e as Error).message}`, 'windows_control_failed');
      }
    },
  };
}
