# Trial branch only: does a notification show on this runner, and as what?
$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [System.Windows.Automation.AutomationElement]; $all = [System.Windows.Automation.Condition]::TrueCondition
function Show-Windows($when) {
  foreach ($w in $ae::RootElement.FindAll('Children', $all)) { "  $when window [$($w.Current.ClassName)] '$($w.Current.Name)' $($w.Current.BoundingRectangle)" }
}
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Q {
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr after, string c, string t);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int n);
  public struct R { public int l, t, r, b; }
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  // The notification on screen, or zero: Windows keeps the window, hidden, between two.
  public static IntPtr Toast(){ IntPtr h=IntPtr.Zero; while((h=FindWindowEx(IntPtr.Zero,h,"Windows.UI.Core.CoreWindow",null))!=IntPtr.Zero){ int c; DwmGetWindowAttribute(h,14,out c,4); R r; GetWindowRect(h,out r); var t=new System.Text.StringBuilder(99); GetWindowText(h,t,99); if(c==0&&t.ToString()=="New notification"&&r.b-r.t>1) return h; } return IntPtr.Zero; }
  public static uint Owner(string c){ uint p=0; var h=FindWindowEx(IntPtr.Zero,IntPtr.Zero,c,null); if(h!=IntPtr.Zero) GetWindowThreadProcessId(h,out p); return p; }
  // Also the windows of Windows' own surfaces, which EnumWindows leaves out.
  public static string All(){ var o=""; IntPtr h=IntPtr.Zero; while((h=FindWindowEx(IntPtr.Zero,h,null,null))!=IntPtr.Zero){ if(!IsWindowVisible(h)) continue; int c; DwmGetWindowAttribute(h,14,out c,4); var n=new System.Text.StringBuilder(99); GetClassName(h,n,99); var t=new System.Text.StringBuilder(99); GetWindowText(h,t,99); R r; GetWindowRect(h,out r); if(r.r-r.l>1) o+="    ["+n+"] '"+t+"' "+r.l+","+r.t+" "+(r.r-r.l)+"x"+(r.b-r.t)+" cloaked "+c+"\n"; } return o; }
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
}
"@
# 1 not present, 2 busy, 3 full screen, 4 presentation, 5 accepts, 6 quiet time (first hour of a new account), 7 store app
function State { $s = 0; [void][Q]::SHQueryUserNotificationState([ref]$s); $s }
function Send-Toast($n) {
  $x = [Windows.Data.Xml.Dom.XmlDocument]::new(); $x.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>Probe $n</text></binding></visual><actions><action content=`"Enter`" activationType=`"protocol`" arguments=`"klorn://toast`"/></actions></toast>")
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))
}
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
function Grab { $z = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $b = [System.Drawing.Bitmap]::new($z.Width, $z.Height); $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen(0, 0, 0, 0, $b.Size); $g.Dispose(); $b }
function Compare-Shots($a, $b) {
  $l = 9999; $t = 9999; $r = 0; $d = 0; $n = 0
  for ($y = 0; $y -lt $a.Height; $y += 6) { for ($x = 0; $x -lt $a.Width; $x += 6) { if ($a.GetPixel($x, $y) -ne $b.GetPixel($x, $y)) { $n++; if ($x -lt $l) { $l = $x }; if ($x -gt $r) { $r = $x }; if ($y -lt $t) { $t = $y }; if ($y -gt $d) { $d = $y } } } }
  "$n points changed, within $l,$t to $r,$d"
}
function Try-All($when) {
  "== $when : state $(State)"
  $a = Grab; Send-Toast $when; Start-Sleep 3; "  toast: $(Compare-Shots $a (Grab))"
  "$([Q]::All())".Split("`n") | Where-Object { $_ -notmatch 'Progman|Shell_TrayWnd|HostedCompute|System Prop' } | ForEach-Object { "  toast$_" }
  Start-Sleep 7
  [void](Start-Process notepad -PassThru); Start-Sleep 3
  foreach ($w in $ae::RootElement.FindAll('Children', $all)) { if ($w.Current.Name -match 'Notepad') { [void][Q]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle) } }
  Start-Sleep 1; $c = [System.Text.StringBuilder]::new(99); [void][Q]::GetClassName([Q]::GetForegroundWindow(), $c, 99); "  front $c"
  $a = Grab
  foreach ($k in @(0x5B, 0), @(0x5A, 0), @(0x5A, 2), @(0x5B, 2)) { [Q]::keybd_event($k[0], 0, $k[1], 0); Start-Sleep -Milliseconds 60 }
  Start-Sleep 2; "  snap: $(Compare-Shots $a (Grab))"
  "$([Q]::All())".Split("`n") | Where-Object { $_ -match 'CoreWindow|Xaml|Island|Snap' -and $_ -match 'cloaked 0' } | ForEach-Object { "  snap$_" }
  foreach ($k in @(0x1B, 0), @(0x1B, 2)) { [Q]::keybd_event($k[0], 0, $k[1], 0) }
  Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1
}
Get-Process | Where-Object Name -match 'OOBE|WWAHost|CloudExp|ShellExp|StartMenu|ShellHost|TextInput|Widgets|SearchHost' | ForEach-Object { "process $($_.Name)" }
foreach ($round in 1..3) {
  foreach ($c in 'UserOOBEWindowClass', 'Shell_OOBEProxy') { $o = [Q]::Owner($c); if ($o) { $n = (Get-Process -Id $o).Name; "$c belongs to $n"; if ($n -ne 'explorer') { Stop-Process -Id $o -Force -ErrorAction Continue } } }
  Get-Process | Where-Object Name -match 'WWAHost|UserOOBE|CloudExp' | Stop-Process -Force -ErrorAction Continue; Start-Sleep 2
}
Stop-Service w32time -ErrorAction SilentlyContinue; Set-Date (Get-Date).AddHours(3) | Out-Null
$c = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\CloudStore\Store\DefaultAccount\Current'
Get-ChildItem $c -ErrorAction SilentlyContinue | Where-Object Name -match 'disturb|quiet' | ForEach-Object { "store $($_.PSChildName)"; Get-ChildItem $_.PSPath | ForEach-Object { $d = (Get-ItemProperty $_.PSPath).Data; "  $($_.PSChildName) $(if ($d) { [BitConverter]::ToString($d) })" } }
Get-Service WpnUserService_* | Restart-Service -Force -ErrorAction Continue
Stop-Process -Name explorer -Force; Start-Sleep 10; if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer; Start-Sleep 8 }
Start-Process explorer 'shell:AppsFolder\Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App'; Start-Sleep 6
foreach ($c in 1..4) {
  $a = Grab; $t0 = Get-Date; Send-Toast $c; $h = [IntPtr]::Zero
  foreach ($i in 1..60) { $h = [Q]::Toast(); if ($h -ne [IntPtr]::Zero) { break }; Start-Sleep -Milliseconds 100 }
  "== toast $c : state $(State), $(if ($h -ne [IntPtr]::Zero) { "on screen after $([int]((Get-Date) - $t0).TotalMilliseconds) ms" } else { 'not on screen' }), $(Compare-Shots $a (Grab))"
  if ($h -ne [IntPtr]::Zero) { Start-Sleep 1; foreach ($e in $ae::FromHandle($h).FindAll('Descendants', $all)) { "  $($e.Current.ControlType.ProgrammaticName) '$($e.Current.Name)' $($e.Current.BoundingRectangle)" } }
  Start-Sleep 9
}
Get-WinEvent -LogName 'Microsoft-Windows-PushNotification-Platform/Operational' -MaxEvents 25 -ErrorAction SilentlyContinue | ForEach-Object { "event $($_.Id) $(($_.Message -replace '\s+', ' ').Substring(0, [Math]::Min(190, $_.Message.Length)))" }
