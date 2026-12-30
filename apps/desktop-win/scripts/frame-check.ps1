# Uses the main window's frame the way a person does: a real pointer and real
# keys on a throwaway machine. It changes the machine's theme and contrast, so
# it runs on a CI runner only, never on somebody's PC.
param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Out)
$ErrorActionPreference = 'Stop'
if (-not $env:GITHUB_ACTIONS) { throw 'frame-check changes system settings: CI runners only' }
New-Item -ItemType Directory -Force $Out | Out-Null
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Drawing.Common, System.Drawing.Primitives, System.Collections -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class F {
  public struct R { public int l, t, r, b; public override string ToString(){ return l+","+t+" "+(r-l)+"x"+(b-t);} }
  public struct P { public int x, y; }
  public delegate bool E(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct HC { public int size; public uint flags; public string scheme; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool EnumWindows(E cb, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref P p);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(P p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct DM { [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dev; public ushort spec, drv, size, extra; public uint fields; public int px, py; public uint orient, fixedOut; public short color, duplex, yres, tt, collate; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string form; public ushort logpx; public uint bpp, w, h, flags, freq, a, b, c, d, e, f2, g, h2; }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplaySettings(string dev, int mode, ref DM m);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int ChangeDisplaySettings(ref DM m, uint f);
  public static string Screen(uint w, uint h){ var m=new DM(); m.size=(ushort)Marshal.SizeOf(typeof(DM)); string all=""; int i=0; bool found=false; var best=m; while(EnumDisplaySettings(null,i++,ref m)){ if(m.w==w&&m.h==h){found=true;best=m;} if(!all.Contains(m.w+"x"+m.h+" ")) all+=m.w+"x"+m.h+" "; } return (found? "change "+ChangeDisplaySettings(ref best,0) : "not offered")+"; "+all; }
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, IntPtr e);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool SystemParametersInfo(uint a, uint p, ref HC v, uint f);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, string l, uint f, uint t, out IntPtr r);
  public static string Cls(IntPtr h){ var s=new StringBuilder(256); GetClassName(h,s,256); return s.ToString(); }
  public static string Txt(IntPtr h){ var s=new StringBuilder(256); GetWindowText(h,s,256); return s.ToString(); }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string c, string t);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  // Also the windows of Windows' own surfaces, which EnumWindows leaves out: the Snap Layouts panel is one.
  public static List<IntPtr> Deep(){ var o=new List<IntPtr>(); IntPtr h=IntPtr.Zero; while((h=FindWindowEx(IntPtr.Zero,h,null,null))!=IntPtr.Zero){ int c; DwmGetWindowAttribute(h,14,out c,4); if(c==0&&IsWindowVisible(h)) o.Add(h); } return o; }
  public static List<IntPtr> All(uint pid){ var o=new List<IntPtr>(); EnumWindows((h,l)=>{ uint p; GetWindowThreadProcessId(h,out p); if((pid==0||p==pid)&&IsWindowVisible(h)) o.Add(h); return true;}, IntPtr.Zero); return o; }
}
"@
[void][F]::SetProcessDpiAwarenessContext([IntPtr](-4))
$script:bad = 0
function Say($name, $ok, $detail) {
  if ($ok) { $m = 'ok  ' } else { $m = 'FAIL'; $script:bad++ }
  Write-Host "$m $name - $detail"
  # What lay over Klorn: every window from the front down to it.
  if (-not $ok) {
    $over = foreach ($t in [F]::All(0)) { if ([F]::Txt($t) -eq 'Klorn') { break }; "$([F]::Cls($t)) '$([F]::Txt($t))'" }
    $f = [F]::GetForegroundWindow(); Write-Host "note in front: $([F]::Cls($f)) '$([F]::Txt($f))'; above Klorn: $($over -join '; ')"
  }
}
function Note($t) { Write-Host "note $t" }
function Shot($n) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = [System.Drawing.Bitmap]::new($b.Width, $b.Height); $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $bmp.Save("$Out/$n.png"); $g.Dispose(); $bmp.Dispose()
}
function Pixel($x, $y) {
  $bmp = [System.Drawing.Bitmap]::new(1, 1); $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($x, $y, 0, 0, $bmp.Size); $c = $bmp.GetPixel(0, 0); $g.Dispose(); $bmp.Dispose(); '#{0:X2}{1:X2}{2:X2}' -f $c.R, $c.G, $c.B
}
function Rect($h) { $r = [F+R]::new(); [void][F]::GetWindowRect($h, [ref]$r); $r }
function Client($h) { $r = [F+R]::new(); [void][F]::GetClientRect($h, [ref]$r); $p = [F+P]::new(); [void][F]::ClientToScreen($h, [ref]$p); $r.l = $p.x; $r.t = $p.y; $r.r += $p.x; $r.b += $p.y; $r }
function Set-Pointer($x, $y) { [void][F]::SetCursorPos([int]$x, [int]$y); [F]::mouse_event(1, 1, 0, 0, 0); [F]::mouse_event(1, -1, 0, 0, 0); Start-Sleep -Milliseconds 120 }
function Press-Left { [F]::mouse_event(2, 0, 0, 0, 0); Start-Sleep -Milliseconds 80 }
function Release-Left { [F]::mouse_event(4, 0, 0, 0, 0); Start-Sleep -Milliseconds 80 }
function Click($x, $y) { Set-Pointer $x $y; Press-Left; Release-Left; Start-Sleep -Milliseconds 700 }
function Drag([double]$x, [double]$y, [double]$dx, [double]$dy) { Set-Pointer $x $y; Press-Left; foreach ($i in 1..12) { Set-Pointer ($x + $dx * $i / 12) ($y + $dy * $i / 12) }; Release-Left; Start-Sleep -Milliseconds 600 }
function Keys([byte[]]$k) { foreach ($c in $k) { [F]::keybd_event($c, 0, 0, 0) }; Start-Sleep -Milliseconds 60; [array]::Reverse($k); foreach ($c in $k) { [F]::keybd_event($c, 0, 2, 0) }; Start-Sleep -Milliseconds 900 }
function Flyout($before) {
  $new = [F]::Deep() | Where-Object { $before -notcontains $_ -and $_ -ne [F]::GetForegroundWindow() -or ($before -notcontains $_) }
  ($new | ForEach-Object { "$([F]::Cls($_)) '$([F]::Txt($_))' $(Rect $_)" }) -join '; '
}
function Start-Klorn($chrome) {
  $env:KLORN_WIN_CHROME = $chrome
  $script:app = Start-Process -FilePath $Exe -PassThru
  $h = [IntPtr]::Zero; $since = Get-Date
  foreach ($i in 1..180) { Start-Sleep -Milliseconds 500; $h = [F]::All($app.Id) | Where-Object { [F]::Txt($_) -eq 'Klorn' -and [F]::GetWindow($_, 4) -eq [IntPtr]::Zero } | Select-Object -First 1; if ($h) { break } }
  if (-not $h) { Shot 'no-window'; $app.Refresh(); throw "no Klorn window ($chrome) after 90 s; ended $($app.HasExited), answers $($app.Responding)" }
  $script:seen = Get-Date; $script:took = ($seen - $since).TotalSeconds; if ($took -gt 8) { Note "slow start: $([math]::Round($took, 1)) s" }
  Start-Sleep -Seconds 8
  [void][F]::SetWindowPos($h, 0, 120, 60, 900, 600, 0x4); [void][F]::SetForegroundWindow($h); Start-Sleep 1
  $h
}
function Stop-Klorn { Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 2 }
function Dark($on) { $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'; New-Item $k -Force -ErrorAction SilentlyContinue | Out-Null; Set-ItemProperty $k AppsUseLightTheme ([int](-not $on)) -Type DWord; $r = [IntPtr]::Zero; [void][F]::SendMessageTimeout([IntPtr]0xffff, 0x1A, 0, 'ImmersiveColorSet', 2, 2000, [ref]$r); Start-Sleep 3 }

Note "Windows $([Environment]::OSVersion.Version) $((Get-CimInstance Win32_OperatingSystem).Caption)"
Get-Process Klorn -ErrorAction SilentlyContinue | ForEach-Object { throw 'a Klorn already runs here' }
# One failed step must not hide the rest: it is counted at the end instead.
$ErrorActionPreference = 'Continue'; $Error.Clear()
# The machine's own first-run screens lie over everything.
foreach ($t in [F]::All(0)) { $o = [uint32]0; [void][F]::GetWindowThreadProcessId($t, [ref]$o); Note "already open: $([F]::Cls($t)) '$([F]::Txt($t))' $(Rect $t) $((Get-Process -Id $o -ErrorAction SilentlyContinue).ProcessName)" }
Keys @(0x1B); Stop-Process -Name StartMenuExperienceHost, SearchHost, WWAHost, UserOOBEBroker -Force -ErrorAction SilentlyContinue; Start-Sleep 2; $Error.Clear()
Note "a larger screen: $([F]::Screen(1920, 1080))"; Start-Sleep 3
$work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; $full = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
Note "screen $full, work area $work"

# ---- the very first start, several times ----
$data = "$env:LOCALAPPDATA/ai.klorn.desktop.win"
foreach ($round in 1..20) {
  if (Test-Path $data) { Remove-Item $data -Recurse -Force -ErrorAction SilentlyContinue }
  $h = Start-Klorn 'custom'; $c = Client $h; $w = Rect $h; $first = $c.t - $w.t; $at = [math]::Round(((Get-Date) - $seen).TotalSeconds, 1)
  # Windows' bar stands in for a page that is slow to show its own; it has to give way.
  while ((($c = Client $h).t - ($w = Rect $h).t) -gt 2 -and ((Get-Date) - $seen).TotalSeconds -lt 40) { Start-Sleep -Milliseconds 50 }
  $gave = [math]::Round(((Get-Date) - $seen).TotalSeconds, 1)
  Say "first start $round" ($took -lt 20 -and ($c.t - $w.t) -le 2 -and ($first -le 2 -or $gave -le 15)) "window after $([math]::Round($took, 1)) s, client starts $first px down $at s after the window, $($c.t - $w.t) px at $gave s"; Stop-Klorn
}
$Error.Clear()

# ---- Klorn's own bar ----
$h = Start-Klorn 'custom'
$dpi = [F]::GetDpiForWindow($h); $s = $dpi / 96.0; $style = [F]::GetWindowLong($h, -16)
$c = Client $h; $w = Rect $h
Note "dpi $dpi, window $w, client $c, style 0x$('{0:X8}' -f $style)"
Shot '01-custom-light'
Say 'no second title bar' ($c.t -le $w.t + 2) "client starts $($c.t - $w.t) px below the window top"
Say 'the bar has its light colour' ((Pixel ($c.l + 200 * $s) ($c.t + 24 * $s)) -eq '#F3F3F3') (Pixel ($c.l + 200 * $s) ($c.t + 24 * $s))
# The name of whatever a press at a point would reach.
function At($x, $y) { $q = [F+P]::new(); $q.x = $x; $q.y = $y; $g = [F]::GetAncestor([F]::WindowFromPoint($q), 2); "$([F]::Cls($g)) '$([F]::Txt($g))'" }
$mx = $c.r - 69 * $s; $my = $c.t + 24 * $s
$p = [F+P]::new(); $p.x = $mx; $p.y = $my; $at = [F]::WindowFromPoint($p)
$hit = [F]::SendMessage($at, 0x84, 0, [IntPtr](([int]$my -shl 16) -bor ([int]$mx -band 0xffff))).ToInt64()
Say 'maximize answers Windows' ([F]::Cls($at) -eq 'KlornSnapOverlay' -and $hit -eq 9) "$([F]::Cls($at)) hit $hit"
$before = [F]::Deep(); $base = Pixel ($c.r - 88 * $s) ($c.t + 4 * $s)
Set-Pointer ($mx - 200) $my; Set-Pointer $mx $my; Start-Sleep -Milliseconds 2500
$fly = Flyout $before; Shot '02-snap-hover'
Say 'the button shows the pointer' ((Pixel ($c.r - 88 * $s) ($c.t + 4 * $s)) -ne $base) "$base to $(Pixel ($c.r - 88 * $s) ($c.t + 4 * $s))"
Say 'Snap Layouts opens on the maximize button' ($fly -match 'XamlExplorerHostIsland') "new windows [$fly]"
# Take the first place it offers, as a person does.
$panel = [F]::Deep() | Where-Object { [F]::Cls($_) -eq 'XamlExplorerHostIslandWindow' } | Select-Object -First 1
if ($panel) {
  $z = Rect $panel; $was = Rect $h; Click ($z.l + 38 * $s) ($z.t + 50 * $s); Start-Sleep 2; $now = Rect $h; Shot '02b-snap-taken'
  Say 'the first place in Snap Layouts takes the window' ([math]::Abs($now.l) -lt 24 -and [math]::Abs(($now.r - $now.l) - $work.Width / 2) -lt 40) "$was to $now"
  Keys @(0x1B); Keys @(0x1B); [void][F]::SetWindowPos($h, 0, 120, 60, 900, 600, 0x4); [void][F]::SetForegroundWindow($h); Start-Sleep 1
}
Set-Pointer ($c.l + 300) ($c.b - 50); Start-Sleep 1
$before = [F]::Deep(); [void][F]::SetForegroundWindow($h); Keys @(0x5B, 0x5A); Start-Sleep 1; $fly = Flyout $before; Shot '03-win-z'; Say 'Win+Z opens Snap Layouts' ($fly -match 'XamlExplorerHostIsland') "new windows [$fly]"; Keys @(0x1B); Start-Sleep 1
[void][F]::SetForegroundWindow($h)

Click $mx $my; $z = Client $h; Shot '04-maximized'
Say 'a click maximizes' ([F]::IsZoomed($h)) "client $z"
Say 'the taskbar stays free' ($z.b -le $work.Bottom -and $z.t -ge $work.Top -and $z.r -le $work.Right -and $z.l -ge $work.Left) "client $z in $work"
$mx2 = $z.r - 69 * $s; $my2 = $z.t + 24 * $s; $p.x = $mx2; $p.y = $my2
Say 'the button is still found when maximized' ([F]::Cls([F]::WindowFromPoint($p)) -eq 'KlornSnapOverlay') ([F]::Cls([F]::WindowFromPoint($p)))
Click $mx2 $my2; Say 'a second click restores' (-not [F]::IsZoomed($h)) "$(Rect $h)"
$c = Client $h; $gx = $c.l + 130 * $s; $gy = $c.t + 24 * $s
$a = Rect $h; Drag $gx $gy 90 50; $b = Rect $h
Say 'the bar drags the window' (($b.l - $a.l) -gt 60 -and ($b.t - $a.t) -gt 30) "$a to $b"
$c = Client $h; $gx = $c.l + 130 * $s; $gy = $c.t + 24 * $s
Set-Pointer $gx $gy; Press-Left; Release-Left; Press-Left; Release-Left; Start-Sleep 1; Say 'a double click maximizes' ([F]::IsZoomed($h)) "$(Rect $h)"
$z = Client $h; Set-Pointer ($z.l + 130 * $s) ($z.t + 24 * $s); Press-Left; Release-Left; Press-Left; Release-Left; Start-Sleep 1; Say 'a double click restores' (-not [F]::IsZoomed($h)) "$(Rect $h)"
# The top edge after many resizes: what lies there, and whether a drag works.
function Edge-Rounds($h) {
  $under = 0; $moved = 0; $seen = @()
  foreach ($i in 1..10) {
    $c = Client $h; Drag ($c.r + 3) (($c.t + $c.b) / 2) $(if ($i % 2) { 50 } else { -50 }) 0
    $c = Client $h; $x = ($c.l + $c.r) / 2 + 160 * $s; $y = $c.t + 1
    $q = [F+P]::new(); $q.x = $x; $q.y = $y; $k = [F]::Cls([F]::WindowFromPoint($q)); $seen += $k; if ($k -ne 'TAURI_DRAG_RESIZE_BORDERS') { $under++ }
    $a = Rect $h; Drag $x $y 0 $(if ($i % 2) { -30 } else { 30 }); $b = Rect $h; if ($a.t -ne $b.t) { $moved++ }
  }
  "edge covered $under of 10, drag worked $moved of 10, seen $(($seen | Sort-Object -Unique) -join ' ')"
}
$r = Edge-Rounds $h; Say 'the top edge after ten resizes' ($r -match 'worked 10') $r
$a = Rect $h
foreach ($edge in @(@('right', 1, 0, 60, 0), @('bottom', 0, 1, 0, 40), @('left', -1, 0, -40, 0), @('top', 0, -1, 0, -30))) {
  $a = Rect $h; $c = Client $h
  $x = switch ($edge[1]) { 1 { $c.r + 3 } -1 { $c.l - 4 } default { ($c.l + $c.r) / 2 + 160 * $s } }
  $y = switch ($edge[2]) { 1 { $c.b + 3 } -1 { $c.t + 1 } default { ($c.t + $c.b) / 2 } }
  Drag $x $y $edge[3] $edge[4]; $b = Rect $h
  Say "the $($edge[0]) edge resizes" ((($b.r - $b.l) -ne ($a.r - $a.l)) -or (($b.b - $b.t) -ne ($a.b - $a.t))) "$a to $b"
}
$a = Rect $h; $c = Client $h; Drag ($c.r + 3) ($c.t + 1) 40 (-20); $b = Rect $h; Say 'the top right corner resizes' (($b.r - $b.l) -ne ($a.r - $a.l) -and -not [F]::IsZoomed($h) -and [F]::IsWindowVisible($h)) "$a to $b"
[void][F]::SetForegroundWindow($h)
Keys @(0x5B, 0x25); $b = Rect $h; Shot '05-snapped-left'; Say 'Win+Left snaps to half' ([math]::Abs(($b.r - $b.l) - $work.Width / 2) -lt 24) "$b"
Keys @(0x1B); [void][F]::ShowWindow($h, 9); [void][F]::SetWindowPos($h, 0, 120, 60, 900, 600, 0x4); [void][F]::SetForegroundWindow($h); Start-Sleep 1; Keys @(0x5B, 0x26); Say 'Win+Up maximizes' ([F]::IsZoomed($h)) "$(Rect $h)"; Keys @(0x5B, 0x28); Start-Sleep 1
[void][F]::ShowWindow($h, 9); [void][F]::SetWindowPos($h, 0, 120, 60, 900, 600, 0x4); [void][F]::SetForegroundWindow($h); Start-Sleep 1
$c = Client $h; Note "over minimize: $(At ($c.r - 115 * $s) ($c.t + 24 * $s))"; Click ($c.r - 115 * $s) ($c.t + 24 * $s); Say 'minimize works' ([F]::IsIconic($h)) "iconic $([F]::IsIconic($h))"; [void][F]::ShowWindow($h, 9); Start-Sleep 1
[void][F]::SetForegroundWindow($h); $c = Client $h
[void][F]::SetWindowPos($h, 0, 60, 40, 480, 520, 0x4); Start-Sleep 1; Shot '06-narrowest'; [void][F]::SetWindowPos($h, 0, 120, 60, 900, 600, 0x4); Start-Sleep 1
Dark $true; $c = Client $h; Shot '07-dark'
Note "dark theme while running: bar $(Pixel ($c.l + 200 * $s) ($c.t + 24 * $s))"
$c = Client $h; Note "over close: $(At ($c.r - 23 * $s) ($c.t + 24 * $s))"; Click ($c.r - 23 * $s) ($c.t + 24 * $s); Say 'close hides and keeps running' (-not [F]::IsWindowVisible($h) -and -not $app.HasExited) "visible $([F]::IsWindowVisible($h)), ended $($app.HasExited)"
Stop-Klorn
$h = Start-Klorn 'custom'; $c = Client $h; Shot '08-dark-start'; Note "dark theme at start: bar $(Pixel ($c.l + 200 * $s) ($c.t + 24 * $s))"; Stop-Klorn


# ---- Windows' bar with Mica ----
$h = Start-Klorn 'mica'; Shot '09-mica-dark'; Stop-Klorn; Dark $false
$h = Start-Klorn 'mica'; $w = Rect $h; $c = Client $h; Shot '10-mica-light'; Note "mica: caption $($c.t - $w.t) px, colour $(Pixel ($w.l + 300) ($w.t + 14))"; Stop-Klorn
$h = Start-Klorn 'system'; Shot '11-system-light'
# The same two questions to Windows' own maximize button: what this machine can show at all.
$w = Rect $h; $before = [F]::Deep(); Set-Pointer ($w.r - 200) ($w.t + 16); Set-Pointer ($w.r - 75) ($w.t + 16); Start-Sleep -Milliseconds 2500; Shot '11-system-hover'; Note "Windows' own bar, hover: new windows [$(Flyout $before)]"
$before = [F]::Deep(); [void][F]::SetForegroundWindow($h); Keys @(0x5B, 0x5A); Start-Sleep 1; Note "Windows' own bar, Win+Z: new windows [$(Flyout $before)]"; Keys @(0x1B); Dark $true; Note "Windows' own bar, dark while running: caption $(Pixel ($w.l + 300) ($w.t + 14)), page $(Pixel ($w.l + 60) ($w.b - 60))"; Dark $false; Stop-Klorn

# ---- what a person gets without any override ----
$file = "$env:APPDATA/ai.klorn.desktop.win/shell-settings.json"
function Frame($name, $json, $own) {
  if (Test-Path $file) { Remove-Item $file }; if ($json) { New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null; [IO.File]::WriteAllText($file, $json) }
  $h = Start-Klorn ''; $w = Rect $h; $c = Client $h; Say $name ((($c.t - $w.t) -le 2) -eq $own) "client starts $($c.t - $w.t) px down"; Stop-Klorn
}
Frame 'a new install gets the Windows bar' $null $false
Frame 'the new bar stays when chosen' '{"windowChrome":"custom","windowChromeChosen":true}' $true
Frame 'a file from 0.4.0 gets the Windows bar' '{"quickAskEnabled":false,"quickAskShortcut":"Ctrl+Alt+K","windowChrome":"system","toastActions":false,"trayUpNext":true}' $false
Frame 'the Windows bar stays when chosen' '{"windowChrome":"system","windowChromeChosen":true}' $false
if (Test-Path $file) { Remove-Item $file }

# ---- no page: the window must still be moved and closed ----
$hosts = "$env:SystemRoot/System32/drivers/etc/hosts"; $kept = [IO.File]::ReadAllText($hosts)
function Usable($name, $own) {
  $w = Rect $h; $c = Client $h; Shot "13-$($name -replace '\W', '-')"
  Say "$name`: $(if ($own) { "Klorn's bar" } else { "Windows' own bar" })" ((($c.t - $w.t) -le 2) -eq $own) "client starts $($c.t - $w.t) px down, colour there $(Pixel ($c.l + 200) ($c.t + 24))"
  $a = Rect $h; Drag ($a.l + 200) ($a.t + 16) 80 40; $b = Rect $h; Say "$name`: it drags" (($b.l - $a.l) -gt 50) "$a to $b"
  $b = Rect $h; Click ($b.r - 75) ($b.t + 16); Say "$name`: maximize" ([F]::IsZoomed($h)) "$(Rect $h)"; [void][F]::ShowWindow($h, 9); Start-Sleep 1
  $b = Rect $h; Click ($b.r - 121) ($b.t + 16); Say "$name`: minimize" ([F]::IsIconic($h)) "iconic $([F]::IsIconic($h))"; [void][F]::ShowWindow($h, 9); Start-Sleep 1
}
function Close-Klorn($name) { [void][F]::SetForegroundWindow($h); $b = Rect $h; Click ($b.r - 29) ($b.t + 16); Say "$name`: close" (-not [F]::IsWindowVisible($h) -and -not $app.HasExited) "visible $([F]::IsWindowVisible($h)), ended $($app.HasExited)" }
# 127.0.0.1 refuses at once; 10.255.255.1 never answers. With nothing kept the
# window shows the browser's own error page; after an earlier start the web app's
# service worker shows its offline page, which is the app's and has Klorn's bar.
$data = "$env:LOCALAPPDATA/ai.klorn.desktop.win"
foreach ($case in @(@('refused, nothing kept', '127.0.0.1', $true, $false), @('no answer, nothing kept', '10.255.255.1', $true, $false), @('refused, used before', '127.0.0.1', $false, $true), @('no answer, used before', '10.255.255.1', $false, $false))) {
  $name = $case[0]
  if ($case[2]) { foreach ($i in 1..10) { if (Test-Path $data) { Remove-Item $data -Recurse -Force -ErrorAction SilentlyContinue; Start-Sleep 1 } }; $Error.Clear(); Note "$name`: kept $(Test-Path $data)" }
  else { $h = Start-Klorn 'custom'; Start-Sleep 6; Stop-Klorn }
  [IO.File]::WriteAllText($hosts, "$kept`r`n$($case[1]) app.klorn.ai`r`n"); ipconfig /flushdns | Out-Null
  $h = Start-Klorn 'custom'; Usable $name $case[3]; Close-Klorn $name; Stop-Klorn
  if ($name -eq 'refused, nothing kept') {
    # The way back: the page can be reached again and is loaded again.
    $h = Start-Klorn 'custom'
    [IO.File]::WriteAllText($hosts, $kept); ipconfig /flushdns | Out-Null
    [void][F]::SetForegroundWindow($h); $b = Client $h; Click (($b.l + $b.r) / 2) ($b.b - 40); Keys @(0x74); Start-Sleep 12
    $w = Rect $h; $c = Client $h; Shot '14-back'; Say 'the page is back: its own bar again' (($c.t - $w.t) -le 2) "client starts $($c.t - $w.t) px down"
    $mx = $c.r - 69 * $s; $my = $c.t + 24 * $s; Click $mx $my; Say 'the page is back: maximize' ([F]::IsZoomed($h)) "$(Rect $h)"
    Stop-Klorn
  }
  [IO.File]::WriteAllText($hosts, $kept); ipconfig /flushdns | Out-Null
}
[IO.File]::WriteAllText($hosts, $kept); ipconfig /flushdns | Out-Null

# ---- high contrast ----
$hc = [F+HC]::new(); $hc.size = [Runtime.InteropServices.Marshal]::SizeOf($hc); $hc.flags = 1
$set = [F]::SystemParametersInfo(0x43, $hc.size, [ref]$hc, 3); Start-Sleep 4
$h = Start-Klorn 'custom'; $w = Rect $h; $c = Client $h; Shot '12-high-contrast'
Say 'high contrast gets the Windows frame' (($c.t - $w.t) -gt 20) "set $set, client starts $($c.t - $w.t) px down"; Stop-Klorn
$hc.flags = 0; [void][F]::SystemParametersInfo(0x43, $hc.size, [ref]$hc, 3)
foreach ($e in $Error) { Say "the script itself" $false "$($e.InvocationInfo.ScriptLineNumber): $e" }
Write-Host "failed: $bad"
if ($bad) { exit 1 }
