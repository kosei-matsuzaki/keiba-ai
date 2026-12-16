# 発走前オッズの記録 (jobs.capture_odds) をタスク スケジューラから起動するためのラッパー。
# 開催の無い日はレース一覧を 1 回取って終わるので、毎朝起動してよい。
# このファイルは BOM 付き UTF-8 で保存する (5.1 は BOM が無いと CP932 で読む)。
# 登録・解除の手順は docs/operations.md「発走前オッズの記録」。

$repo = Split-Path -Parent $PSScriptRoot
$dataDir = if ($env:KEIBA_DATA_DIR) { $env:KEIBA_DATA_DIR } else { Join-Path $repo "data" }
$logDir = Join-Path $dataDir "logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir ("capture-odds-{0:yyyyMMdd}.log" -f (Get-Date))

# Norton の TLS 傍受下で netkeiba に繋ぐため (CLAUDE.local.md)。
$env:KEIBA_TLS_RELAX_STRICT = "1"
$env:PYTHONIOENCODING = "utf-8"

Set-Location (Join-Path $repo "backend")
# リダイレクトは cmd に任せる。PowerShell 5.1 の >> は UTF-16 で書き、
# native の stderr (ログの出力先) を ErrorRecord に包むため。
$cmdArgs = ($args | ForEach-Object { "`"$_`"" }) -join " "
cmd /c "uv run --offline python -m jobs.capture_odds $cmdArgs >> `"$log`" 2>&1"
exit $LASTEXITCODE
