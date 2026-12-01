// 설정 › 조작의 키보드 · 모바일 (폰 터치) 설명(u9_7 · U9-05). 읽기 전용: 켜고 끄기 · 감도를 저장할 서버 값이 없어 지금 배치만 적는다.
// 키 표는 시뮬 조종 키(simdrive KEYS)와 Space 정지(App 공통 층)만. 실기 조종 화면 키(serverdrive.tsx · drive.tsx KEY)는 달라서 «다르다» 한 줄만.

/** [보이는 키, 하는 일, 물리 키(e.code)]. controls.test 가 simdrive KEYS 와 맞춘다. 이동은 방향키만 적는다(R15 · mai 12/01: 로봇 탭 「방향키 이동」 과 같게 · W · S 는 표에서 뺌) */
export const KEY_GUIDE: [string, string, string[]][] = [
  ['↑ · ↓', '앞 · 뒤', ['ArrowUp', 'ArrowDown']],
  ['← · →', '옆걸음', ['ArrowLeft', 'ArrowRight']],
  ['A · D', '돌기', ['KeyA', 'KeyD']],
  ['Space', '정지 (모든 화면 · 글 입력 칸에서는 띄어쓰기)', ['Space']],
];
/** 실기 폰 조종(drive.tsx)은 PC 로봇 탭과 같은 명령표(robotact stickTok · serverdrive permitted): 조직 속도 상한 안에서만 앞 · 뒤 · 옆, 밖이면 0 + 까닭 */
export const PHONE_BASIS = '시뮬 조종 기준입니다. 실기는 조직 속도 상한 안에서 앞 · 뒤 · 옆으로 가고, 막힌 동작은 조종 화면에 까닭이 나옵니다.';
export const NO_SAVE = '속도 값은 아래 시뮬 값에서 바꿉니다.';   // W188: 「서버 값이 아직 없어」 빈 상태 글 뺌 · 바꿀 곳 한 줄만

const Row = ({ k, what }: { k: string; what: string }) => <div className="st-row"><span>{what}</span><b className="mono">{k}</b></div>;

export function ControlsGuide() {
  return <>
    <section className="lv-card" aria-label="키보드">
      <h2>키보드</h2>
      {KEY_GUIDE.map(([k, what]) => <Row key={k} k={k} what={what} />)}
      <p className="st-note">시뮬 조종 기준입니다. 실기 조종 화면은 조종 방식에 따라 키가 다릅니다.</p>
    </section>
    <section className="lv-card" aria-label="모바일 (폰 터치)">
      <h2>모바일 (폰 터치)</h2>
      <Row k="왼쪽 스틱" what="앞 · 뒤 (시뮬은 옆으로 밀면 옆걸음)" />
      <Row k="오른쪽 스틱" what="돌기" />
      <Row k="떼기" what="스틱에서 손을 떼면 해당 움직임이 멈춥니다." />
      <p className="st-note">정지 버튼은 늘 오른쪽 아래에 있습니다.</p>
      <p className="st-note" data-ctl-basis>{PHONE_BASIS}</p>
      <p className="st-note" data-ctl-why>{NO_SAVE}</p>
    </section>
  </>;
}
