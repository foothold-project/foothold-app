// 로봇 설정 「연결」 묶음의 「Wi-Fi 바꾸기」(팀장 12/02 16:38 B2 · 조정 17:10 확정): 실기 로봇 추가 Wi-Fi 시안 4차와 같은 길.
// PC 앱 열기 QR(로봇 id 를 붙임) → 폰 합류 → 새 망 · 비밀번호 → 폰 화면 Wi-Fi QR(wifi_only) → 로봇 얼굴 카메라.
// 비밀번호는 짝 맺기 세션의 봉인(seal.ts)으로만 건너가고 서버 평문 0. 등록은 하지 않는다(이미 등록된 로봇).
// 로봇이 새 망에 1 분 안에 붙지 못하면 에이전트가 옛 망으로 돌아가 RETURNED 를 알리고(에이전트 ff36ebd3 join_wifi), 이 창은 까닭 글을 띄운다.
// 이 파일은 로봇에 몸 명령을 보내지 않는다(서버 짝 맺기 세션 · offer 만).
import { useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api';
import { newLinkKey } from '../../seal';
import { AddModal } from '../u2/pairflow';
import { PcLinkConnect, useLink } from '../u2/link-flow';
import '../u2/robot-add.css';

/** 창은 로봇 추가 창(PairFlow)과 같은 자리 = 로봇 탭 바탕(.proto.u4)에. 설정 칸 안에 두면 칸의 흐림(backdrop-filter)이 고정 위치의 기준이 되어 칸 안에 갇힌다 */
export const Top = ({ children }: { children: ReactNode }) => {
  const at = typeof document === 'undefined' ? null : document.querySelector('[data-u4]');
  return at ? createPortal(children, at) : <>{children}</>;
};

export function WifiChange({ robot, name, cancel, close }: { robot: string; name: string; cancel?: AbortSignal; close: (moved: string | null) => void }) {
  const keyText = useMemo(newLinkKey, []);
  const [moved, setMoved] = useState<string | null>(null);
  const s = useLink({ side: 'PC', keyText, cancel, name, robotId: robot,
    open: (signal) => api.newPairingLink(signal),
    paired: () => setMoved(s.link?.ssid ?? '') });
  if (moved !== null) return <Top><AddModal at="wifi_done" title={`${name} · Wi-Fi 바꾸기`} close={() => close(moved)} cls="u4-wifi">
    <section className="addf-card" role="status" data-wifi-moved>
      <span className="addf-ok" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><path d="M6 12.5l4 4L18 8" /></svg></span>
      <h3>새 Wi-Fi 에 붙었습니다</h3>
      <p><span translate="no">{moved || '새 망'}</span> 으로 서버에 다시 연결됐습니다.</p>
    </section>
    <section className="addf-card"><span className="addf-fill" /><button type="button" className="addf-big" data-wifi-moved-close onClick={() => close(moved)}>닫기</button></section>
  </AddModal></Top>;
  return <Top><AddModal at="wifi_change" title={`${name} · Wi-Fi 바꾸기`} close={() => close(null)} cls="u4-wifi">
    <PcLinkConnect s={s} keyText={keyText} code={null} />
  </AddModal></Top>;
}
