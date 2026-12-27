# 再取得できないデータを含む全体を、別のドライブに保存する (jobs.backup_db --to)。最新の 2 回分を残す。
# JRA-VAN のデータを含むため、解約時は保存先も削除する (docs/jra-van-migration.md)。
# このファイルは BOM 付き UTF-8 で保存する (5.1 は BOM が無いと CP932 で読む)。
#
#   .\scripts\backup.ps1               今すぐ保存する
#   .\scripts\backup.ps1 -Register     毎週火曜 10:00 に登録する (取り込みと重ならない時間帯)
#   .\scripts\backup.ps1 -Unregister   登録を解除する

param([switch]$Register, [switch]$Unregister, [string]$To = "D:\keiba-ai-backup")

$name = "keiba-backup"
if ($Unregister) { Unregister-ScheduledTask -TaskName $name -Confirm:$false; return }
if ($Register) {
    $run = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -To `"$To`""
    # PC が起動していなかったときは、次に起動した後で実行する
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2)
    Register-ScheduledTask -Force -TaskName $name -Settings $settings `
        -Action (New-ScheduledTaskAction -Execute "powershell.exe" -Argument $run) `
        -Trigger (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Tuesday -At "10:00") | Select-Object TaskName, State
    return
}

$repo = Split-Path -Parent $PSScriptRoot
$dataDir = if ($env:KEIBA_DATA_DIR) { $env:KEIBA_DATA_DIR } else { Join-Path $repo "data" }
$log = Join-Path $dataDir "logs\backup.log"
$env:PYTHONIOENCODING = "utf-8"
Set-Location (Join-Path $repo "backend")
cmd /c "uv run --offline --no-sync python -m jobs.backup_db --to `"$To`" >> `"$log`" 2>&1"
exit $LASTEXITCODE
