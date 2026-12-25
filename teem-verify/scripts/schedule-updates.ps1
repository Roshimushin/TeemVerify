# Runs update.ps1 every 5 minutes while you're signed in to Windows. Run once per computer.
# To stop: Unregister-ScheduledTask -TaskName 'TeemVerify update'

$script = Join-Path $PSScriptRoot 'update.ps1'
# conhost --headless keeps a window from flashing up on each run.
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument `
    "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)
$options = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4)

Register-ScheduledTask -TaskName 'TeemVerify update' -Action $action -Trigger $trigger `
    -Settings $options -Description 'Pulls merged TeemVerify code from GitHub every 5 minutes.' -Force | Out-Null
Write-Host "Scheduled: 'TeemVerify update', every 5 minutes."
