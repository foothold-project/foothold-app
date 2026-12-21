// 데모가 보여 주는 녹화 · 스틸. 모두 이미 공개된 README 자료(docs/media)이고, 빌드 때 이 묶음 안으로 복사된다.
// 출처 구분: 앱 화면 녹화이며 화면 속 로봇은 서버 시뮬 로봇(K-xx)이다. 실기 몸을 찍은 녹화는 여기 없다.
import controlGif from '../../../../docs/media/control-drive.gif?url';
import missionGif from '../../../../docs/media/mission-report.gif?url';
import robotGif from '../../../../docs/media/screens/app-2-robot.gif?url';
import rehearsalGif from '../../../../docs/media/screens/app-5-rehearsal.gif?url';
import reportGif from '../../../../docs/media/screens/app-6-report.gif?url';
import recordGif from '../../../../docs/media/screens/app-7-record.gif?url';
import mapTop from '../../../../mobile/sim/assets/element-course/top.png?url';
import logoDark from '../../public/brand/assets/logo/v1/foothold-lockup-primary-dark.svg?url';

export { logoDark, mapTop };

/** 출처 표지. 화면마다 이 셋 가운데 하나를 붙인다 */
export type Source = 'synthetic' | 'recording' | 'sim';
export const SOURCE_LABEL: Record<Source, string> = {
  synthetic: '합성 데이터',
  recording: '앱 화면 녹화',
  sim: '시뮬레이션 결과',
};
export const SOURCE_NOTE: Record<Source, string> = {
  synthetic: '이 브라우저 안에서 만든 샘플 값입니다. 측정값이 아닙니다.',
  recording: '2026-12 발표 판 앱을 녹화했습니다. 화면 속 로봇은 서버 시뮬 로봇입니다.',
  sim: '샘플 일정을 걷기 속도표로 빠르게 재생한 계산 결과입니다. 실제 로봇은 움직이지 않습니다.',
};

/** 직접 체험하는 곳. 이 쪽은 데모와 다른 호스팅에도 올라가므로 늘 온전한 주소를 쓴다 (링크만, 요청은 보내지 않는다) */
export const DEMO_URL = 'https://demo.foothold-project.dev';

/** 채용 검토용 영상. 파일은 저장소에 두지 않고 호스팅에 올린다: 파일을 함께 올리는 빌드에만 VITE_REVIEW_VIDEO=1 을 준다. 없으면 자리도 그리지 않는다 */
export const REVIEW = import.meta.env.VITE_REVIEW_VIDEO === '1'
  ? { src: `${import.meta.env.BASE_URL}review/foothold-hiring-demo.mp4`, poster: `${import.meta.env.BASE_URL}review/poster.jpg`,
    scenes: [   // 영상 자막 그대로
      { at: '0:00', text: '관제: 모의 기체 3대의 임무 진행 상태와 위치 확인' },
      { at: '0:15', text: '시뮬 로봇 3: 카메라, 라이다, 지도 화면 확인' },
      { at: '0:32', text: '시뮬 로봇 3: 임무를 일시정지하고 키보드로 직접 조종' },
      { at: '0:48', text: '시뮬 로봇 3: 조종을 끝내고 일시정지한 임무로 복귀' },
      { at: '0:58', text: '하루 모의 실행: 오늘 일정을 미리 계산하고 보고서와 기록 조회' },
    ] } : null;

export type Still = { src: string; caption: string };
export type Clip = { id: string; title: string; summary: string; gif: string; seconds: number; stills: Still[] };

const still = (name: string, caption: string): Still => ({ src: `${import.meta.env.BASE_URL}stills/${name}.webp`, caption });

export const CLIPS: Clip[] = [
  {
    id: 'control', title: '관제에서 로봇 한 대로', seconds: 24, gif: controlGif,
    summary: '여러 대를 한 화면에서 비교하고, 한 대를 골라 로봇 화면으로 들어갑니다.',
    stills: [
      still('control-1', '관제: 여러 대의 상태 · 배터리 · 임무를 타일로 봅니다. 경고 · 주의가 붙은 칸이 앞으로 옵니다.'),
      still('control-2', '칸을 줄이면 16 대가 한 화면에 들어옵니다. 오른쪽 작은 지도는 고른 로봇을 따라갑니다.'),
      still('control-3', '로봇을 누를 때마다 작은 지도와 오른쪽 요약이 그 로봇으로 바뀝니다.'),
      still('control-4', '두 번 누르면 로봇 화면입니다. 센서 · 임무 진행 · 조종 단추가 한곳에 있습니다.'),
    ],
  },
  {
    id: 'mission', title: '임무 · 예행 · 보고서', seconds: 24, gif: missionGif,
    summary: '임무를 일정에 넣고, 하루를 예행으로 미리 돌린 뒤 보고서를 봅니다.',
    stills: [
      still('mission-1', '빈 로봇에 임무를 더하고 경로를 3D 로 미리 봅니다.'),
      still('mission-2', '시간을 고르고 일정에 넣으면 일정표에 새 칸이 바로 생깁니다.'),
      still('mission-3', '예행: 하루 일정을 빠르게 재생해 길이 겹치는 곳과 충전소 몰림을 먼저 봅니다. 실제 로봇은 움직이지 않습니다.'),
      still('mission-4', '예행이 끝나면 보고서가 남고, 실제로 돈 임무와 나란히 비교합니다.'),
    ],
  },
];

/** 체험 단계에 곁들이는 짧은 녹화 (같은 공개 자료) */
export const STEP_CLIPS = { robot: robotGif, rehearsal: rehearsalGif, report: reportGif, record: recordGif } as const;

/** 근거 링크 (공개 저장소). 이동만 하고 요청은 보내지 않는다 */
export const REPO = 'https://github.com/foothold-project/foothold-app';
export const EVIDENCE = [
  { label: '저장소 README', href: `${REPO}#readme` },
  { label: '예행 계산 (dayrehearse.ts)', href: `${REPO}/blob/main/apps/web/src/screens/dayrehearse.ts` },
  { label: '조종권 · 정지 규칙 (serverdrive.tsx)', href: `${REPO}/blob/main/apps/web/src/serverdrive.tsx` },
  { label: '기록 다시 보기 (historyu8.tsx)', href: `${REPO}/blob/main/apps/web/src/screens/historyu8.tsx` },
  { label: '이 데모의 코드', href: `${REPO}/tree/main/apps/web/hiring-demo` },
];
