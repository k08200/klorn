# Trial branch only: does a notification show on this runner, and as what?
$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [System.Windows.Automation.AutomationElement]; $all = [System.Windows.Automation.Condition]::TrueCondition
function Show-Windows($when) {
  foreach ($w in $ae::RootElement.FindAll('Children', $all)) { "  $when window [$($w.Current.ClassName)] '$($w.Current.Name)' $($w.Current.BoundingRectangle)" }
}
"explorer $(@(Get-Process explorer -ErrorAction SilentlyContinue).Count) host $(@(Get-Process ShellExperienceHost -ErrorAction SilentlyContinue).Count) session $((Get-Process -Id $PID).SessionId)"
Get-Service | Where-Object Name -match '^Wpn' | ForEach-Object { "service $($_.Name) $($_.Status)" }
foreach ($k in 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications', 'HKCU:\Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications', 'HKLM:\Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings', 'HKLM:\Software\Policies\Microsoft\Windows\Explorer', 'HKCU:\Software\Policies\Microsoft\Windows\Explorer') { "key $k : $((Get-ItemProperty $k -ErrorAction SilentlyContinue | Select-Object * -ExcludeProperty PS* | ConvertTo-Json -Compress))" }
Show-Windows 'before'
function Send-Toast($n) {
  $x = [Windows.Data.Xml.Dom.XmlDocument]::new(); $x.LoadXml("<toast><visual><binding template=`"ToastGeneric`"><text>Probe $n</text></binding></visual><actions><action content=`"Enter`" activationType=`"protocol`" arguments=`"klorn://toast`"/></actions></toast>")
  $n2 = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id); "setting $($n2.Setting)"
  $n2.Show([Windows.UI.Notifications.ToastNotification]::new($x))
}
Send-Toast 1
foreach ($i in 1..6) { Start-Sleep 1; if ($i -in 2, 5) { Show-Windows "after $i s" } }
"kept $(@([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($id)).Count)"
# As in Settings > Notifications: on.
$k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications'; New-Item $k -Force | Out-Null; Set-ItemProperty $k ToastEnabled 1 -Type DWord
Get-Service WpnUserService_* | Restart-Service -Force -ErrorAction Continue; Start-Sleep 4
Send-Toast 2
foreach ($i in 1..5) { Start-Sleep 1; if ($i -in 2, 5) { Show-Windows "second, after $i s" } }
"kept $(@([Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory($id)).Count)"
