# Trial branch only: Klorn's first start on a machine that never ran it, before
# the trial touches the desktop or the clock. Fails when no window shows in 20 s.
param([string]$Exe)
if (-not $env:GITHUB_ACTIONS) { throw 'ends programs: CI runners only' }
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class C {
  public delegate bool E(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(E c, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static int Seen(uint pid){ int s=0; EnumWindows((h,l)=>{ uint p; GetWindowThreadProcessId(h,out p); var t=new StringBuilder(64); GetWindowText(h,t,64); if(p==pid&&t.ToString()=="Klorn"){ s|=1; if(IsWindowVisible(h)) s|=2; } return true; }, IntPtr.Zero); return s; }
}
"@
$env:KLORN_WIN_CHROME = 'custom'; $bad = 0
foreach ($n in 1..3) {
  $t = [Diagnostics.Stopwatch]::StartNew(); $app = Start-Process $Exe -PassThru; $made = $shown = $null
  while ($t.Elapsed.TotalSeconds -lt 120 -and -not $shown) {
    $at = [math]::Round($t.Elapsed.TotalSeconds, 1); $s = [C]::Seen($app.Id)
    if (-not $made -and ($s -band 1)) { $made = $at }
    if ($s -band 2) { $shown = $at }
    Start-Sleep -Milliseconds 100
  }
  $good = $shown -and $shown -le 20; if (-not $good) { $bad++ }
  "$(if ($good) { 'ok  ' } else { 'FAIL' }) untouched machine, start $n - window made $made s, shown $shown s"
  Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 5
  Get-Process msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep 2
}
exit $bad
