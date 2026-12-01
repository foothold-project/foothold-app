// 「뒤 2 m」 단추 한 곳(W71 · lead 13:47 · W73 에서 robotu4 밖으로 옮김): 로봇 탭 가운데 3D(Stage) · 라이다 3D(lidar3d) 가 같은 글 · 칩 · 자리로 쓴다.
import { REAR_LABEL } from './proto/tileview';

/** 시점을 옮긴 뒤 로봇 뒤 2 m 로 돌아가는 단추: 관제 타일 · 시뮬 칸과 같은 글 REAR_LABEL · 옆 「뒤따라 보기」 와 같은 칩(g dk tag) */
export function RearBack({ onBack }: { onBack: () => void }) {
  return <button type="button" className="g dk tag" style={{ right: '24px', top: '64px', cursor: 'pointer', zIndex: 3 }} data-u4-home3d onClick={(e) => { onBack(); e.currentTarget.blur(); }}>{REAR_LABEL}</button>;
}
