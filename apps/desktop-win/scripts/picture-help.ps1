# Trial branch only: what the picture run needs from Windows. CI runners only.
param([string]$Do, [string]$A, [string]$B)
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'changes system settings: CI runners only' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  public struct R { public int l, t, r, b; } public struct P { public int x, y; }
  public delegate bool E(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct HC { public int size; public uint flags; public string scheme; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool EnumWindows(E cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool SystemParametersInfo(uint a, uint p, ref HC v, uint f);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, string l, uint f, uint t, out IntPtr r);
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint p, byte[] pa, ref uint m, byte[] ma, IntPtr t);
  [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(byte[] r);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(byte[] r);
  // The call the Settings app makes for "Scale": steps relative to the recommended one.
  public static string Scale(int percent){
    int[] all={100,125,150,175,200,225,250,300,350,400,450,500}; uint p,m; GetDisplayConfigBufferSizes(2,out p,out m);
    var pa=new byte[72*p]; var ma=new byte[64*m]; int q=QueryDisplayConfig(2,ref p,pa,ref m,ma,IntPtr.Zero); if(q!=0||p==0) return "no display path "+q;
    var g=new byte[32]; BitConverter.GetBytes(-3).CopyTo(g,0); BitConverter.GetBytes(32).CopyTo(g,4); Array.Copy(pa,0,g,8,12);
    int got=DisplayConfigGetDeviceInfo(g); int min=BitConverter.ToInt32(g,20), cur=BitConverter.ToInt32(g,24), max=BitConverter.ToInt32(g,28); if(got!=0) return "not readable "+got;
    int want=Array.IndexOf(all,percent)+min; // min is minus the recommended step
    var s=new byte[24]; BitConverter.GetBytes(-4).CopyTo(s,0); BitConverter.GetBytes(24).CopyTo(s,4); Array.Copy(pa,0,s,8,12); BitConverter.GetBytes(want).CopyTo(s,20);
    return "min "+min+" now "+cur+" max "+max+" want "+want+" result "+DisplayConfigSetDeviceInfo(s);
  }
  public static IntPtr Main(uint pid){ IntPtr o=IntPtr.Zero; EnumWindows((h,l)=>{ uint p; GetWindowThreadProcessId(h,out p); var s=new StringBuilder(64); GetWindowText(h,s,64); if(p==pid&&IsWindowVisible(h)&&s.ToString()=="Klorn"&&GetWindow(h,4)==IntPtr.Zero){o=h;return false;} return true;}, IntPtr.Zero); return o; }
}
"@
[void][W]::SetProcessDpiAwarenessContext([IntPtr](-4))
function Get-Main {
  foreach ($i in 1..20) { $p = Get-Process klorn-desktop-win -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { $h = [W]::Main($p.Id); if ($h -ne [IntPtr]::Zero) { return $h } }; Start-Sleep -Milliseconds 500 }
  throw 'no Klorn window'
}
switch ($Do) {
  'shot' {
    $h = Get-Main; [void][W]::SetForegroundWindow($h); Start-Sleep -Milliseconds 900
    $r = [W+R]::new(); [void][W]::DwmGetWindowAttribute($h, 9, [ref]$r, 16)
    $bmp = [System.Drawing.Bitmap]::new($r.r - $r.l, $r.b - $r.t); $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($r.l, $r.t, 0, 0, $bmp.Size); $bmp.Save($A); "$($bmp.Width)x$($bmp.Height) dpi $([W]::GetDpiForWindow($h))"
  }
  'size' { $h = Get-Main; [void][W]::SetWindowPos($h, 0, 100, 60, [int]$A, [int]$B, 4); Start-Sleep 1 }
  'type' { [void][W]::SetForegroundWindow((Get-Main)); [System.Windows.Forms.SendKeys]::SendWait($A); Start-Sleep 1 }
  'keys' { [void][W]::SetForegroundWindow((Get-Main)); [System.Windows.Forms.SendKeys]::SendWait($A); Start-Sleep 1 }
  'scale' { [W]::Scale([int]$A); Start-Sleep 3 }
  'under-maximize' {
    $h = Get-Main; $r = [W+R]::new(); [void][W]::GetClientRect($h, [ref]$r); $s = [W]::GetDpiForWindow($h) / 96
    $p = [W+P]::new(); $p.x = $r.r - 69 * $s; $p.y = 24 * $s; [void][W]::ClientToScreen($h, [ref]$p)
    $n = [System.Text.StringBuilder]::new(64); [void][W]::GetClassName([W]::WindowFromPoint($p), $n, 64); $n.ToString()
  }
  'dark' {
    $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'; if (-not (Test-Path $k)) { New-Item $k -Force | Out-Null }
    foreach ($n in 'AppsUseLightTheme', 'SystemUsesLightTheme') { Set-ItemProperty $k $n ([int]($A -eq '0')) -Type DWord }
    $o = [IntPtr]::Zero; [void][W]::SendMessageTimeout([IntPtr]0xffff, 0x1A, 0, 'ImmersiveColorSet', 2, 2000, [ref]$o); Start-Sleep 3
  }
  'contrast' { $hc = [W+HC]::new(); $hc.size = [Runtime.InteropServices.Marshal]::SizeOf($hc); $hc.flags = [uint32]$A; [W]::SystemParametersInfo(0x43, $hc.size, [ref]$hc, 3); Start-Sleep 4 }
  # The same arguments by policy, for a runtime that passes over the variable.
  'arguments' {
    $k = 'HKLM:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments'
    if ($A) { New-Item $k -Force | Out-Null; Set-ItemProperty $k 'klorn-desktop-win.exe' $A } elseif (Test-Path $k) { Remove-Item $k }
  }
  'processes' {
    Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'klorn|msedgewebview2' } | ForEach-Object { $l = "$($_.CommandLine)"; "note process $($_.Name) $($_.ProcessId): $($l.Substring(0, [Math]::Min(700, $l.Length)))" }
    Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -in 9333, 8001 | ForEach-Object { "note listening $($_.LocalAddress):$($_.LocalPort)" }
  }
  default { throw "unknown: $Do" }
}
