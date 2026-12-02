# FOOTHOLD 관제 PC 앱 지우기: 아이콘 둘과 %LOCALAPPDATA%\FOOTHOLD\pc-app (앱 창 프로필 · 로그인 포함).
$ErrorActionPreference = 'Continue'
$Name = 'FOOTHOLD 관제'
foreach ($folder in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
    Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath (Join-Path $folder "$Name.lnk")
}
$Dir = Join-Path $env:LOCALAPPDATA 'FOOTHOLD\pc-app'
Set-Location $env:TEMP
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $Dir
Write-Host '지웠습니다.'
