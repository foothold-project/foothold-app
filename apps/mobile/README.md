분류: FOOTHOLD 운영자 앱 개발판
작성: Codex MOB · 2026-11-29
근거: 팀장 모바일 조종 화면 지시 · 시안 u1~u14 · 설치형 앱 계획 #639
요지: Capacitor 8.5.2 Android·iPhone 앱 빌드와 연결
상태: Android debug 빌드 · iPhone Xcode 프로젝트

# FOOTHOLD 운영자 앱

앱을 설치하고 시작 화면에서 현장의 HTTPS 서버 주소를 입력한다. 앱은 같은 WebView에서 서버의 모바일 `/#/drive`를 연다. 휴대폰 가로 화면에서 담당 로봇 하나를 골라 앞 카메라·조종 막대·정지·말하기와 임무·알림을 본다. 화면은 서버에 배포한 모바일 화면 판에 따라 갱신된다.

같은 출처의 HTTPS 세션 쿠키, REST, WebSocket을 사용한다. A6가 적용된 서버는 세션에서 음성 기능을 알리고, 화면은 마이크를 허용한 뒤 녹음을 `POST /api/v1/robots/{id}/voice`로 보낸다. 조종권과 STOP은 서버 모바일 화면의 경로를 쓴다. Android의 마이크·카메라 권한 요청은 선택한 서버에서 오고 그 서버 화면이 열려 있을 때 처리한다. iOS의 권한 요청은 선택한 서버의 최상위 프레임에서 처리한다.

## Android debug APK

Node.js 22 이상, JDK 21, Android SDK 36을 준비한다. 셸 환경에서 `JAVA_HOME`, `ANDROID_HOME`을 설정한다.

```sh
cd apps/mobile
npm ci
npm run android:debug
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

개발판 앱 ID는 `org.footholdproject.app.dev`, 표시 버전은 `1.3.0-dev`, 버전 코드는 `22`다. 이전 개발판에 덮어 설치하려면 같은 Android 디버그 서명 키가 필요하다.

## M1 MacBook에서 iPhone 빌드

Node.js 22 이상, Xcode 26 이상과 iOS Simulator 런타임을 준비한다. 이 프로젝트는 Swift Package Manager를 사용하고 대상 iOS는 15 이상이다. [Capacitor 개발 환경](https://capacitorjs.com/docs/getting-started/environment-setup)

```sh
cd apps/mobile
node --version
xcodebuild -version
npm ci
npm run ios:sync
xcodebuild -project ios/App/App.xcodeproj -scheme App \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build/ios-simulator CODE_SIGNING_ALLOWED=NO build
npx cap open ios
```

Xcode에서 iPhone Simulator를 선택하고 Run을 눌러 서버 주소 → 로그인 → 로봇 한 대 → 조종 화면을 확인한다. 마이크와 카메라는 iPhone 실기에서 권한 창과 동작을 확인한다. USB로 연결한 iPhone에 설치하려면 Xcode의 Signing & Capabilities에서 사용자가 개발 팀과 프로비저닝을 직접 선택해야 한다.

네이티브 앱의 알림 종은 로그인 세션의 서버 알림을 표시한다. iOS 빌드·설치, 실폰 및 네이티브 백그라운드 알림은 추가 검증 범위다.
