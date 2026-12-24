# 開催日の自動更新 (jobs.raceday) をタスク スケジューラから起動するためのラッパー。
# 開催の無い日はすぐに終わるので、毎日起動してよい。
# このファイルは BOM 付き UTF-8 で保存する (5.1 は BOM が無いと CP932 で読む)。
#
#   .\scripts\raceday.ps1               当日の更新 (最終レースまで動き続ける)
#   .\scripts\raceday.ps1 --prepare     翌日の出馬表の取り込み
#   .\scripts\raceday.ps1 -Register     上の 2 つを毎日 7:30 と 20:00 に登録する
#   .\scripts\raceday.ps1 -Unregister   登録を解除する

param([switch]$Register, [switch]$Unregister)

$tasks = @(
    @{ Name = "keiba-raceday"; At = "07:30"; Args = "" },
    @{ Name = "keiba-raceday-prepare"; At = "20:00"; Args = "--prepare" }
)

if ($Unregister) {
    foreach ($t in $tasks) { Unregister-ScheduledTask -TaskName $t.Name -Confirm:$false }
    return
}
if ($Register) {
    foreach ($t in $tasks) {
        $run = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" $($t.Args)"
        # スリープ中なら PC を起こす。時刻を過ぎて起動したときは、起動後すぐに実行する
        $settings = New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 12)
        Register-ScheduledTask -Force -TaskName $t.Name -Settings $settings `
            -Action (New-ScheduledTaskAction -Execute "powershell.exe" -Argument $run) `
            -Trigger (New-ScheduledTaskTrigger -Daily -At $t.At) | Select-Object TaskName, State
    }
    return
}

$repo = Split-Path -Parent $PSScriptRoot
$dataDir = if ($env:KEIBA_DATA_DIR) { $env:KEIBA_DATA_DIR } else { Join-Path $repo "data" }
$logDir = Join-Path $dataDir "logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir ("raceday-{0:yyyyMMdd}.log" -f (Get-Date))

# TLS を傍受するウイルス対策ソフトの下で netkeiba に繋ぐため (core/tls.py)。
$env:KEIBA_TLS_RELAX_STRICT = "1"
$env:PYTHONIOENCODING = "utf-8"

Set-Location (Join-Path $repo "backend")
# リダイレクトは cmd に任せる。理由は capture-odds.ps1 と同じ。
$cmdArgs = ($args | ForEach-Object { "`"$_`"" }) -join " "
cmd /c "uv run --offline --no-sync python -m jobs.raceday $cmdArgs >> `"$log`" 2>&1"
exit $LASTEXITCODE
