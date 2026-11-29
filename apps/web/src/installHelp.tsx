const COPY = {
  ko: {
    android: 'Chrome 메뉴(⋮)에서 홈 화면에 추가 → 설치를 선택하세요.',
    ios: 'Safari에서 공유 → 홈 화면에 추가를 선택하세요. 「웹 앱으로 열기」가 보이면 켜세요.',
    iosUse: '아이콘으로 열면 주소창 없이 표시됩니다. 알림은 iOS 16.4 이상에서 이 아이콘으로 열어 켜세요. 말하기에서 마이크 권한을 허용한 뒤 다시 길게 누르세요.',
    other: '공유 메뉴에서 홈 화면에 추가한 뒤 아이콘으로 열면 주소창 없이 표시됩니다.',
  },
  en: {
    android: 'In Chrome, choose menu (⋮) → Add to Home screen → Install.',
    ios: 'In Safari, choose Share → Add to Home Screen. Turn on Open as Web App if shown.',
    iosUse: 'Open from the icon to hide the address bar. On iOS 16.4 or later, open from the icon to enable notifications. After allowing microphone access, press and hold Speak again.',
    other: 'Add to Home Screen from the share menu and open from the icon to hide the address bar.',
  },
};

export function InstallHelp({ lang, fallback }: { lang: keyof typeof COPY; fallback: boolean }) {
  const { userAgent, platform, maxTouchPoints } = navigator;
  const ios = /iPhone|iPad|iPod/.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1);
  const android = /Android/.test(userAgent);
  const copy = COPY[lang];
  if (!ios && !android && !fallback) return null;

  return <div data-full-tip translate="no">
    <p>{ios ? copy.ios : android ? copy.android : copy.other}</p>
    {ios && <p>{copy.iosUse}</p>}
  </div>;
}
