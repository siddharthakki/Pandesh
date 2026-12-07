# Global Play/Pause media key (pauses whatever is playing). Used only to stop playback this test started.
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class MediaKey { [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra); }
"@
[MediaKey]::keybd_event(0xB2, 0, 0, [UIntPtr]::Zero)  # VK_MEDIA_STOP
[MediaKey]::keybd_event(0xB2, 0, 2, [UIntPtr]::Zero)
'media-stop-sent'
