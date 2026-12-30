# For frame-check.ps1: a runner's desktop as an hour-old PC has it. Windows shows no
# notification in the first hour of an account, and its first setup lies over the
# screen. -Undo puts the clock back. CI runners only.
param([switch]$Undo)
if (-not $env:GITHUB_ACTIONS) { throw 'changes the clock and ends programs: CI runners only' }
if ($Undo) { Set-Date (Get-Date).AddHours(-3) | Out-Null; Start-Service w32time -ErrorAction SilentlyContinue; return }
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
foreach ($round in 1..3) {
  foreach ($c in 'UserOOBEWindowClass', 'Shell_OOBEProxy') { $o = [Q]::Owner($c); if ($o -and (Get-Process -Id $o).Name -ne 'explorer') { Stop-Process -Id $o -Force -ErrorAction Continue } }
  Get-Process | Where-Object Name -match 'WWAHost|UserOOBE|CloudExp' | Stop-Process -Force -ErrorAction Continue; Start-Sleep 2
}
Stop-Service w32time -ErrorAction SilentlyContinue; Set-Date (Get-Date).AddHours(3) | Out-Null
Get-Service WpnUserService_* | Restart-Service -Force -ErrorAction SilentlyContinue
Stop-Process -Name explorer -Force; Start-Sleep 10; if (-not (Get-Process explorer -ErrorAction SilentlyContinue)) { Start-Process explorer; Start-Sleep 8 }
Start-Process explorer 'shell:AppsFolder\Microsoft.Windows.ShellExperienceHost_cw5n1h2txyewy!App'; Start-Sleep 6
Get-Process | Where-Object Name -match 'WWAHost|UserOOBE' | Stop-Process -Force -ErrorAction SilentlyContinue
# The firewall's own question about a program that listens would lie over the app; the rules stay as they are.
Set-NetFirewallProfile -All -NotifyOnListen False -ErrorAction Continue
Get-Process | Where-Object Name -match 'SecurityHealthHost|SecHealthUI' | Stop-Process -Force -ErrorAction SilentlyContinue
# A notice of the machine's own that comes up over the app under test.
Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" | ForEach-Object { $up = Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ParentProcessId)"; "wsl started by $($up.Name)" }
Get-Process wsl -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
# It comes back every few minutes and takes the keyboard, so it starts as a program that shows nothing and ends.
$k = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\wsl.exe'
New-Item $k -Force | Out-Null; Set-ItemProperty $k Debugger "$env:SystemRoot\System32\systray.exe"
$s = 0; [void][Q]::SHQueryUserNotificationState([ref]$s); "desktop state $s, first setup $([Q]::Owner('UserOOBEWindowClass'))"
exit 0
