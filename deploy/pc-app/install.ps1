# FOOTHOLD 관제 PC 앱 설치 (Windows 10 · 11). 관리자 권한 없이 이 사용자에게만 설치한다.
# 바탕화면 · 시작 메뉴에 「FOOTHOLD 관제」 아이콘을 만들고, 누르면 Edge (없으면 Chrome) 가 주소창 없는 앱 창으로
# 아래 서버를 연다. 앱 창 전용 프로필을 쓰므로 평소 브라우저의 기록 · 로그인과 섞이지 않는다.
# 서버 주소는 설치 파일을 만들 때 들어간다 (deploy/build_app_installers.py --origin).
$ErrorActionPreference = 'Stop'
$Origin = '__FH_ORIGIN__'
$Name = 'FOOTHOLD 관제'
$Dir = Join-Path $env:LOCALAPPDATA 'FOOTHOLD\pc-app'

function Find-Browser {
    $places = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA) | Where-Object { $_ }
    foreach ($rel in @('Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe')) {
        foreach ($base in $places) {
            $path = Join-Path $base $rel
            if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }
        }
    }
    return $null
}

$browser = Find-Browser
if (-not $browser) {
    Write-Host 'Microsoft Edge 나 Google Chrome 을 찾지 못했습니다. 둘 중 하나를 설치한 뒤 다시 실행해 주세요.'
    exit 1
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
foreach ($file in @('foothold.ico', 'uninstall.ps1', 'uninstall.cmd')) {
    Copy-Item -Force -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $Dir
}
$profileDir = Join-Path $Dir 'profile'
$arguments = "--app=$Origin/ --user-data-dir=`"$profileDir`" --no-first-run --no-default-browser-check --start-maximized"
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
    $link = $shell.CreateShortcut((Join-Path $folder "$Name.lnk"))
    $link.TargetPath = $browser
    $link.Arguments = $arguments
    $link.WorkingDirectory = $Dir
    $link.IconLocation = (Join-Path $Dir 'foothold.ico')
    $link.Description = "$Name · $Origin"
    $link.Save()
}
Write-Host "설치했습니다. 바탕화면의 「$Name」 아이콘으로 엽니다. 서버: $Origin"
Start-Process -FilePath $browser -ArgumentList $arguments
