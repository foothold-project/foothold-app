; FOOTHOLD 관제 PC 앱 설치 마법사 (Windows 10 · 11, NSIS 3). deploy/build_app_installers.py 가 makensis 로 만든다.
; 관리자 권한 없이 이 사용자에게만 설치한다 (%LOCALAPPDATA%\FOOTHOLD\pc-app). 바탕 화면 · 시작 메뉴에
; 「FOOTHOLD 관제」 바로가기를 만들고, 누르면 Edge (없으면 Chrome) 가 주소창 없는 앱 창으로 ORIGIN 서버를 연다.
; 앱 창 전용 프로필을 쓰므로 평소 브라우저의 기록 · 로그인과 섞이지 않는다. 제거는 설정 › 앱 또는 시작 메뉴.
; 빌드 때 받는 값: ORIGIN (https 주소, 검사 끝난 값) · VERSION · OUTFILE · ASSETS (foothold.ico · welcome.bmp 자리)

Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define NAME "FOOTHOLD 관제"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\FOOTHOLD-PC"

Name "${NAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\FOOTHOLD\pc-app"
BrandingText "FOOTHOLD · ${VERSION}"

!include "MUI2.nsh"
!include "LogicLib.nsh"

!define MUI_ICON "${ASSETS}\foothold.ico"
!define MUI_UNICON "${ASSETS}\foothold.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS}\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ASSETS}\welcome.bmp"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "이 PC 에 FOOTHOLD 관제 앱을 설치합니다.$\r$\n$\r$\n서버: ${ORIGIN}$\r$\n판: ${VERSION}$\r$\n$\r$\n관리자 권한은 필요 없습니다. Microsoft Edge 나 Google Chrome 이 있어야 합니다."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "FOOTHOLD 관제 열기"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenApp

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"

Var Browser
Var AppArgs

Function FindBrowser
  StrCpy $Browser ""
  ${If} ${FileExists} "$PROGRAMFILES\Microsoft\Edge\Application\msedge.exe"
    StrCpy $Browser "$PROGRAMFILES\Microsoft\Edge\Application\msedge.exe"
  ${ElseIf} ${FileExists} "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
    StrCpy $Browser "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
  ${ElseIf} ${FileExists} "$LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
    StrCpy $Browser "$LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
  ${ElseIf} ${FileExists} "$PROGRAMFILES\Google\Chrome\Application\chrome.exe"
    StrCpy $Browser "$PROGRAMFILES\Google\Chrome\Application\chrome.exe"
  ${ElseIf} ${FileExists} "$PROGRAMFILES64\Google\Chrome\Application\chrome.exe"
    StrCpy $Browser "$PROGRAMFILES64\Google\Chrome\Application\chrome.exe"
  ${ElseIf} ${FileExists} "$LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    StrCpy $Browser "$LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  ${EndIf}
FunctionEnd

Function .onInit
  Call FindBrowser
  ${If} $Browser == ""
    MessageBox MB_ICONSTOP "Microsoft Edge 나 Google Chrome 을 찾지 못했습니다. 둘 중 하나를 설치한 뒤 다시 실행해 주세요." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function OpenApp
  Exec '"$Browser" $AppArgs'
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR"
  File "${ASSETS}\foothold.ico"
  StrCpy $AppArgs '--app=${ORIGIN}/ --user-data-dir="$INSTDIR\profile" --no-first-run --no-default-browser-check --start-maximized'
  CreateShortCut "$DESKTOP\${NAME}.lnk" "$Browser" "$AppArgs" "$INSTDIR\foothold.ico" 0 SW_SHOWNORMAL "" "${NAME} · ${ORIGIN}"
  CreateShortCut "$SMPROGRAMS\${NAME}.lnk" "$Browser" "$AppArgs" "$INSTDIR\foothold.ico" 0 SW_SHOWNORMAL "" "${NAME} · ${ORIGIN}"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "FOOTHOLD"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\foothold.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "${ORIGIN}/"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

; 지우기: 바로가기 둘 · 설치 폴더 (앱 창 프로필 · 로그인 포함) · 「앱 및 기능」 항목
Section "Uninstall"
  Delete "$DESKTOP\${NAME}.lnk"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$INSTDIR\foothold.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR\profile"
  RMDir "$INSTDIR"
  RMDir "$LOCALAPPDATA\FOOTHOLD"
  DeleteRegKey HKCU "${UNINST_KEY}"
SectionEnd
