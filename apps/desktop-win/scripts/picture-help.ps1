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
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string c, string t);
  [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")] static extern int Cloaked(IntPtr h, int a, out int v, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  // The notification on screen, or zero: Windows keeps its window, hidden, between two.
  public static IntPtr Toast(){ IntPtr h=IntPtr.Zero; while((h=FindWindowEx(IntPtr.Zero,h,"Windows.UI.Core.CoreWindow","New notification"))!=IntPtr.Zero){ int c; Cloaked(h,14,out c,4); R r; GetWindowRect(h,out r); if(c==0&&r.b-r.t>1) return h; } return IntPtr.Zero; }
  public static string Titles(){ string o=""; EnumWindows((h,l)=>{ var s=new StringBuilder(90); GetWindowText(h,s,90); if(IsWindowVisible(h)&&s.Length>0) o+="["+s+"] "; return true;}, IntPtr.Zero); return o; }
  public static IntPtr Titled(string part){ IntPtr o=IntPtr.Zero; EnumWindows((h,l)=>{ var s=new StringBuilder(512); GetWindowText(h,s,512); if(IsWindowVisible(h)&&s.ToString().Contains(part)){o=h;return false;} return true;}, IntPtr.Zero); return o; }
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, IntPtr e);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  public static void Front(IntPtr h){
    foreach (int go in new[]{0,1,2,3}) {
      if (GetForegroundWindow()==h) return;
      uint o; uint me=GetCurrentThreadId(), other=GetWindowThreadProcessId(GetForegroundWindow(), out o);
      if (go==1) { keybd_event(0x12,0,0,IntPtr.Zero); keybd_event(0x12,0,2,IntPtr.Zero); }
      if (go==3) { ShowWindow(h,6); System.Threading.Thread.Sleep(300); ShowWindow(h,9); }
      if (go>=2) AttachThreadInput(me,other,true);
      BringWindowToTop(h); SetForegroundWindow(h);
      if (go>=2) AttachThreadInput(me,other,false);
      System.Threading.Thread.Sleep(350);
    }
  }
  // What has the keyboard, for the log.
  public static string Holder(){ IntPtr f=GetForegroundWindow(); var c=new StringBuilder(90); var t=new StringBuilder(90); GetClassName(f,c,90); GetWindowText(f,t,90); uint o; GetWindowThreadProcessId(f,out o); return c+" '"+t+"' of "+o; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct DM { [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dev; public ushort spec, drv, size, extra; public uint fields; public int px, py; public uint orient, fixedOut; public short color, duplex, yres, tt, collate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string form; public ushort logpx; public uint bpp, w, h, flags, freq, a, b, c, d, e, f2, g, h2; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DM m);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int ChangeDisplaySettings(ref DM m, uint f);
  public static string Screen(uint w, uint h){ var m=new DM(); m.size=(ushort)Marshal.SizeOf(typeof(DM)); string all=""; int i=0; bool found=false; var best=m; while(EnumDisplaySettings(null,i++,ref m)){ if(m.w==w&&m.h==h){found=true;best=m;} if(!all.Contains(m.w+"x"+m.h+" ")) all+=m.w+"x"+m.h+" "; } return (found? "change "+ChangeDisplaySettings(ref best,0) : "not offered")+"; "+all; }
  public static IntPtr Main(uint pid){ IntPtr o=IntPtr.Zero; EnumWindows((h,l)=>{ uint p; GetWindowThreadProcessId(h,out p); var s=new StringBuilder(64); GetWindowText(h,s,64); if(p==pid&&IsWindowVisible(h)&&s.ToString()=="Klorn"&&GetWindow(h,4)==IntPtr.Zero){o=h;return false;} return true;}, IntPtr.Zero); return o; }
}
"@
[void][W]::SetProcessDpiAwarenessContext([IntPtr](-4))
function Get-Main {
  foreach ($i in 1..20) { $p = Get-Process klorn-desktop-win -ErrorAction SilentlyContinue | Select-Object -First 1; if ($p) { $h = [W]::Main($p.Id); if ($h -ne [IntPtr]::Zero) { return $h } }; Start-Sleep -Milliseconds 500 }
  throw 'no Klorn window'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [System.Windows.Automation.AutomationElement]; $all = [System.Windows.Automation.Condition]::TrueCondition
# Which programs start after a press, and what window is on top then.
function Start-Watch { Register-CimIndicationEvent -Query 'SELECT * FROM Win32_ProcessStartTrace' -SourceIdentifier started -ErrorAction SilentlyContinue }
function Watch-Start {
  Start-Sleep 4; $names = @(Get-Event -SourceIdentifier started -ErrorAction SilentlyContinue | ForEach-Object { $_.SourceEventArgs.NewEvent.ProcessName } | Select-Object -Unique)
  "; toast still there: $([W]::Toast() -ne [IntPtr]::Zero); started [$($names -join ', ')]; windows $([W]::Titles())"
}
# The pointer over the notification's text, as before a press: Windows keeps it up then.
function Set-Over { $h = [W]::Toast(); if ($h -ne [IntPtr]::Zero) { $o = $ae::FromHandle($h).Current.BoundingRectangle; if ($o.Width -gt 10) { [void][W]::SetCursorPos([int]($o.X + 60), [int]($o.Y + 60)); [W]::mouse_event(1, 1, 0, 0, 0) } } }
function Get-Toast {
  $h = [W]::Toast(); if ($h -eq [IntPtr]::Zero) { return }
  $found = @($ae::FromHandle($h).FindAll('Descendants', $all))
  $texts = @($found | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Text' } | ForEach-Object { $_.Current.Name })
  $buttons = @($found | Where-Object { $_.Current.ControlType.ProgrammaticName -eq 'ControlType.Button' })
  if ($texts.Count) { @{ texts = $texts; buttons = $buttons } }
}
switch ($Do) {
  'shot' {
    $h = Get-Main; [W]::Front($h); Start-Sleep -Milliseconds 900
    $r = [W+R]::new(); [void][W]::DwmGetWindowAttribute($h, 9, [ref]$r, 16)
    $bmp = [System.Drawing.Bitmap]::new($r.r - $r.l, $r.b - $r.t); $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($r.l, $r.t, 0, 0, $bmp.Size); $bmp.Save($A); "$($bmp.Width)x$($bmp.Height) dpi $([W]::GetDpiForWindow($h)), in front: $([W]::GetForegroundWindow() -eq $h)"
  }
  # A real mouse click at a place in the page (page pixels).
  'click' {
    $h = Get-Main; [W]::Front($h); Start-Sleep -Milliseconds 400; $s = [W]::GetDpiForWindow($h) / 96; $p = [W+P]::new(); $p.x = [double]$A * $s; $p.y = [double]$B * $s; [void][W]::ClientToScreen($h, [ref]$p)
    [void][W]::SetCursorPos($p.x, $p.y); Start-Sleep -Milliseconds 250; [W]::mouse_event(2, 0, 0, 0, 0); Start-Sleep -Milliseconds 60; [W]::mouse_event(4, 0, 0, 0, 0); Start-Sleep -Milliseconds 600
    "clicked $($p.x),$($p.y), in front: $([W]::GetForegroundWindow() -eq $h), holder $([W]::Holder())"
  }
  'size' { $h = Get-Main; [void][W]::SetWindowPos($h, 0, 100, 60, [int]$A, [int]$B, 4); Start-Sleep 1 }
  'type' { [System.Windows.Forms.SendKeys]::SendWait($A); Start-Sleep 1 }
  'keys' { [void][W]::SetForegroundWindow((Get-Main)); [System.Windows.Forms.SendKeys]::SendWait($A); Start-Sleep 1 }
  'resolution' { [W]::Screen([uint32]$A, [uint32]$B).Split(';')[0]; Start-Sleep 3 }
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
  # Waits up to B seconds for a notification holding the text A: what it says and offers. Digits never leave here.
  'toast' {
    $end = (Get-Date).AddSeconds([int]$B); $t = $null
    while ((Get-Date) -lt $end) { $t = Get-Toast; if ($t -and (($t.texts -join ' ') -match $A)) { break }; if ($t) { $other = ($t.texts -join ' | ') -replace '\d{4,}', '######' }; $t = $null; Start-Sleep -Milliseconds 150 }
    if ($t) { Set-Over }
    if ($t) { @{ texts = @($t.texts | ForEach-Object { $_ -replace '\d{4,}', '######' }); buttons = @($t.buttons | ForEach-Object { $_.Current.Name }) } | ConvertTo-Json -Compress } else { "none$(if ($other) { ", instead: $other" })" }
  }
  # A real mouse click on the notification's button A, the notification holding the text B.
  'press' {
    if ($env:KLORN_WATCH) { Start-Watch }
    $was = ''; $r = $null
    foreach ($i in 1..40) {
      $t = Get-Toast
      if ($t -and (($t.texts -join ' ') -match $B)) {
        Set-Over; $x = $t.buttons | Where-Object { $_.Current.Name -eq $A } | Select-Object -First 1
        if (-not $x) { throw 'no such button' }
        $n = $x.Current.BoundingRectangle; if ($n.Width -gt 10 -and "$n" -eq $was) { $r = $n; break }; $was = "$n"
      }
      Start-Sleep -Milliseconds 100
    }
    if (-not $r) { throw 'that notification is not on screen' }
    $holder = [W]::Holder(); [void][W]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)); [W]::mouse_event(1, 1, 0, 0, 0); Start-Sleep -Milliseconds 350
    [W]::mouse_event(2, 0, 0, 0, 0); Start-Sleep -Milliseconds 90; [W]::mouse_event(4, 0, 0, 0, 0)
    $after = @(foreach ($i in 1..40) { [W]::Holder() -replace "'.*'", ''; Start-Sleep -Milliseconds 20 }) | Select-Object -Unique
    $more = ''; if ($env:KLORN_WATCH) { $more = Watch-Start }
    Start-Sleep -Milliseconds 500; $left = Get-Toast; $still = [bool]($left -and (($left.texts -join ' ') -match $B)); [void][W]::SetCursorPos(8, 8)
    "holder before $holder; after [$($after -join ', ')]; still there: $still; pressed at $([int]$r.X),$([int]$r.Y) $([int]$r.Width)x$([int]$r.Height)$more"
  }
  # Until the last case's notification is gone, and nothing of the machine's own lies on top.
  'quiet' {
    # Windows 11 sometimes opens a terminal of its own for WSL.
    Stop-Process -Name wsl, WindowsTerminal -Force -ErrorAction SilentlyContinue
    [void][W]::SetCursorPos(8, 8); [W]::mouse_event(1, 1, 0, 0, 0); $free = 0; $n = 0
    while ($free -lt 6 -and $n -lt 250) { $n++; if ([W]::Toast() -eq [IntPtr]::Zero) { $free++ } else {
        $free = 0
        # Its own cross puts it away into the Notification Center.
        if ($n % 5 -eq 0) { $t = Get-Toast; $x = $t.buttons | Where-Object { $_.Current.Name -match 'Notification Center' } | Select-Object -First 1; if ($x) { try { $x.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() } catch { } } }
      }
      Start-Sleep -Milliseconds 200
    }
    "quiet after $n looks, holder $([W]::Holder())"
  }
  'front-app' { $h = Get-Main; [W]::Front($h); Start-Sleep -Milliseconds 700; "front $([W]::GetForegroundWindow() -eq $h), holder $([W]::Holder())" }
  'away' { [void][W]::SetCursorPos(8, 8); 'away' }
  'front' {
    $h = [IntPtr]::Zero; foreach ($i in 1..60) { $h = [W]::Titled($A); if ($h -ne [IntPtr]::Zero) { break }; Start-Sleep -Milliseconds 500 }
    if ($h -eq [IntPtr]::Zero) { throw "no window: $A among $([W]::Titles())" }
    [W]::Front($h); Start-Sleep -Milliseconds 700; "front $([W]::GetForegroundWindow() -eq $h), holder $([W]::Holder())"
  }
  'front-is' { $s = [System.Text.StringBuilder]::new(512); [void][W]::GetWindowText([W]::GetForegroundWindow(), $s, 512); "$($s.ToString().Contains($A))" }
  # What the Notepad window holds, as a comparison only.
  'notepad' {
    $w = $ae::FromHandle([W]::Titled('Notepad')); $box = $w.FindAll('Descendants', $all) | Where-Object { $_.Current.ClassName -match 'RichEdit|Edit' } | Select-Object -First 1
    if (-not $box) { return 'no text box' }
    $text = $box.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(100).Trim()
    if ($text -eq '') { 'empty' } elseif ($text -eq $A) { 'the code' } else { "something else, $($text.Length) characters" }
  }
  'clipboard' { $c = "$(Get-Clipboard -Raw)".Trim(); if ($c -eq $A) { 'the code' } elseif ($c -eq '') { 'empty' } else { 'something else' } }
  'screen' {
    $z = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp = [System.Drawing.Bitmap]::new($z.Width, $z.Height)
    [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen(0, 0, 0, 0, $bmp.Size); $bmp.Save($A); 'saved'
  }
  # What the installer does for klorn:// links, for this account on this runner.
  # The same link by hand: tells a deaf app from a press that never arrived.
  'link' { Start-Watch; Start-Process $A; "opened$(Watch-Start)" }
  'straight' { Start-Watch; Start-Process $A -ArgumentList $B; "handed over$(Watch-Start)" }
  'links' {
    $k = 'HKCU:\Software\Classes\klorn'; New-Item "$k\shell\open\command" -Force | Out-Null
    Set-ItemProperty $k '(default)' 'URL:klorn'; Set-ItemProperty $k 'URL Protocol' ''; Set-ItemProperty "$k\shell\open\command" '(default)' "`"$A`" `"%1`""
  }
  default { throw "unknown: $Do" }
}
