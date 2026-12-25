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
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
}
"@
# 1 not present, 2 busy, 3 full screen, 4 presentation, 5 accepts, 6 quiet time (first hour of a new account), 7 store app
function State { $s = 0; [void][Q]::SHQueryUserNotificationState([ref]$s); $s }
function Send-Toast($n) {
  $x = [Windows.Data.Xml.Dom.XmlDocument]::new(); $x.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>Probe $n</text></binding></visual><actions><action content=`"Enter`" activationType=`"protocol`" arguments=`"klorn://toast`"/></actions></toast>")
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($x))
}
function Try-All($when) {
  "== $when : state $(State), oobe $(@($ae::RootElement.FindAll('Children', $all) | Where-Object { $_.Current.ClassName -match 'OOBE' }).Count)"
  Send-Toast $when; Start-Sleep 3; Show-Windows 'toast?' | Where-Object { $_ -match 'CoreWindow|Xaml|Island|Notif' }
  $n = Start-Process notepad -PassThru; Start-Sleep 3
  foreach ($w in $ae::RootElement.FindAll('Children', $all)) { if ($w.Current.Name -match 'Notepad') { [void][Q]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle) } }
  Start-Sleep 1; $c = [System.Text.StringBuilder]::new(99); [void][Q]::GetClassName([Q]::GetForegroundWindow(), $c, 99); "  front $c"
  foreach ($k in @(0x5B, 0), @(0x5A, 0), @(0x5A, 2), @(0x5B, 2)) { [Q]::keybd_event($k[0], 0, $k[1], 0); Start-Sleep -Milliseconds 60 }
  Start-Sleep 2; Show-Windows 'snap?' | Where-Object { $_ -match 'CoreWindow|Xaml|Island|Snap' }
  foreach ($k in @(0x1B, 0), @(0x1B, 2)) { [Q]::keybd_event($k[0], 0, $k[1], 0) }
  Get-Process notepad -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1
}
Get-Process | Where-Object Name -match 'OOBE|WWAHost|CloudExp|ShellExp|StartMenu|ShellHost|TextInput|Widgets|SearchHost' | ForEach-Object { "process $($_.Name)" }
Try-All 'as it is'
Get-Process | Where-Object Name -match 'OOBE|WWAHost|CloudExp' | Stop-Process -Force -ErrorAction Continue
$e = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\UserProfileEngagement'; New-Item $e -Force | Out-Null; Set-ItemProperty $e ScoobeSystemSettingEnabled 0 -Type DWord
Stop-Process -Name explorer -Force; Start-Sleep 8; if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer; Start-Sleep 8 }
Try-All 'first setup closed, new shell'
Stop-Service w32time -ErrorAction SilentlyContinue; Set-Date (Get-Date).AddHours(3) | Out-Null; Start-Sleep 2
Try-All 'three hours later'
Stop-Process -Name explorer -Force; Start-Sleep 8; if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer; Start-Sleep 8 }
Try-All 'three hours later, new shell'
Get-Process | Where-Object Name -match 'OOBE|WWAHost|CloudExp|ShellExp|StartMenu|ShellHost' | ForEach-Object { "process $($_.Name)" }
Set-Date (Get-Date).AddHours(-3) | Out-Null
