# Independent Core Audio reads: master volume + mute, and peak meters per audio session.
#   -Cmd get | setvol -Value 0..1 | setmute -Value 0/1 | peaks -Seconds N
param([string]$Cmd = 'get', [double]$Value = 0, [int]$Seconds = 5)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Threading; using System.Diagnostics;
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] public class MMDevEnumCom {}
[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevEnum { int EnumAudioEndpoints(int a, int b, out IntPtr c); int GetDefaultAudioEndpoint(int flow, int role, out IMMDev dev); }
[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDev { int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IEpVol {
  int RegisterControlChangeNotify(IntPtr p); int UnregisterControlChangeNotify(IntPtr p); int GetChannelCount(out uint n);
  int SetMasterVolumeLevel(float v, ref Guid c); int SetMasterVolumeLevelScalar(float v, ref Guid c);
  int GetMasterVolumeLevel(out float v); int GetMasterVolumeLevelScalar(out float v);
  int SetChannelVolumeLevel(uint ch, float v, ref Guid c); int SetChannelVolumeLevelScalar(uint ch, float v, ref Guid c);
  int GetChannelVolumeLevel(uint ch, out float v); int GetChannelVolumeLevelScalar(uint ch, out float v);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid c); int GetMute([MarshalAs(UnmanagedType.Bool)] out bool m);
}
[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMeter { int GetPeakValue(out float v); }
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISessMgr2 { int GetAudioSessionControl(IntPtr a, uint b, out IntPtr c); int GetSimpleAudioVolume(IntPtr a, uint b, out IntPtr c); int GetSessionEnumerator(out ISessEnum e); }
[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISessEnum { int GetCount(out int n); int GetSession(int i, out ISessCtl2 s); }
[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISessCtl2 {
  int GetState(out int s); int p1(); int p2(); int p3(); int p4(); int p5(); int p6(); int p7(); int p8(); int p9(); int p10();
  int GetProcessId(out uint pid);
}
public static class Aud {
  static readonly Guid VolIid = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
  static readonly Guid MeterIid = new Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064");
  static readonly Guid MgrIid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
  static IMMDev Dev() { var e = (IMMDevEnum)new MMDevEnumCom(); IMMDev d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d)); return d; }
  static object Act(IMMDev d, Guid iid) { object o; Guid g = iid; Marshal.ThrowExceptionForHR(d.Activate(ref g, 23, IntPtr.Zero, out o)); return o; }
  public static string Run(string cmd, double val, int secs) {
    var d = Dev(); var vol = (IEpVol)Act(d, VolIid); Guid ctx = Guid.Empty;
    if (cmd == "setvol") Marshal.ThrowExceptionForHR(vol.SetMasterVolumeLevelScalar((float)val, ref ctx));
    if (cmd == "setmute") Marshal.ThrowExceptionForHR(vol.SetMute(val != 0, ref ctx));
    float v; bool m; vol.GetMasterVolumeLevelScalar(out v); vol.GetMute(out m);
    var sb = new StringBuilder();
    sb.Append("{\"volume\":" + v.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + ",\"mute\":" + (m ? "true" : "false"));
    if (cmd == "peaks") {
      var meter = (IMeter)Act(d, MeterIid); var mgr = (ISessMgr2)Act(d, MgrIid);
      float masterMax = 0; var max = new Dictionary<uint, float>(); var state = new Dictionary<uint, int>();
      int n = Math.Max(1, secs * 10);
      for (int i = 0; i < n; i++) {
        float mp; meter.GetPeakValue(out mp); if (mp > masterMax) masterMax = mp;
        ISessEnum en; mgr.GetSessionEnumerator(out en); int c; en.GetCount(out c);
        for (int k = 0; k < c; k++) {
          ISessCtl2 s; en.GetSession(k, out s); uint pid; s.GetProcessId(out pid); int st; s.GetState(out st);
          float pk = 0; try { ((IMeter)s).GetPeakValue(out pk); } catch (Exception) { }
          if (!max.ContainsKey(pid) || pk > max[pid]) max[pid] = pk; state[pid] = st;
        }
        Thread.Sleep(100);
      }
      sb.Append(",\"masterPeak\":" + masterMax.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + ",\"sessions\":[");
      bool first = true;
      foreach (var kv in max) {
        string name = ""; try { name = Process.GetProcessById((int)kv.Key).ProcessName; } catch (Exception) { }
        if (!first) sb.Append(","); first = false;
        sb.Append("{\"pid\":" + kv.Key + ",\"name\":\"" + name.Replace("\"", "") + "\",\"peak\":" + kv.Value.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + ",\"state\":" + state[kv.Key] + "}");
      }
      sb.Append("]");
    }
    sb.Append("}"); return sb.ToString();
  }
}
"@
[Aud]::Run($Cmd, $Value, $Seconds)
