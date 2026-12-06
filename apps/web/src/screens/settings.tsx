// 설정 탭(02 F-ST-01·02, 03 UX §5). 묶음은 시안 u9 배치(U9-04, 11-28): 나 · 현장 · 로봇과 안전 · 화면과 조작 · 기기. 조직 값은 서버(05 §8)가 범위·교차 검사,
// 고치기는 총괄만(운영 관리자는 보기만). 계정 관리(05 §2 /users)·시뮬 로봇 이름(05 §3)은 총괄에게만 보인다(01 AU-04: 권한 없는 기능은 숨김).
import { Fragment, useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { ClipStorage, GaitName, OrgSettings, OrgSettingsPatch, RobotSummary, Session, User as ApiUser } from '../../../contracts/ts';
import { api, expireAuth, type ApiFail } from '../api';
import { robotName, type Role, type User } from '../fake';
import orgSettingsSchema from '../../../contracts/schema/OrgSettings.json';
import { REAL_CAPS as phoneCaps, simTune } from '../phone';
import { Chip, type Ctx } from '../screens';
import { ControlsGuide } from './controls';
import { PushSettings } from './pushSettings';
import { THEMES, setThemePref, useTheme } from '../theme';
import './settings.css';
import { ROBOT_409 } from './robotarchive';
import { Pick } from './u4/pick';
import { KindIcon } from './u4/kindicon';
import { setLang, useLang } from '../lang';
import { fleetKind } from '../fleetorder';
import { VoiceGuide } from './voice-guide';
import { NotificationPreferences } from './notification-preferences';
import { Crowd, Network, ONLY_ADMIN, Pager, Why, grow, md, orAbsent, useLoad, when as whenAt } from './field-settings';
import { perWith } from './pageturn';
import { GAITS } from '../gait';
import { P4Head, P4I, P4Icon } from './phonev4';

/** 서버가 값을 주지 않은 칸: 회색 「기본값」 하나(서버가 따로 정하지 않아 기본값이 적용됨 · 까닭 글 없음 · W125 P1 · 팀장 빈 칸 규칙 11/30 21:32) */
const NO_VALUE = '기본값';
/** 슬라이더 옆 값 글: 빈 값 · null · 숫자가 아닌 값(NaN · 무한)은 0.00 으로 그리지 않는다(REVIEW-PR573 P2 · 낮은 지적) */
export const simOut = (v: unknown, unit = '') => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? `${n.toFixed(2)}${unit ? ` ${unit}` : ''}` : NO_VALUE;
};
const REAL_CAPS = { ...phoneCaps, real_max_wz: orgSettingsSchema.properties.real_max_wz.maximum };

type Msg = { text: string; ok?: boolean } | null;
/** 긴 이름·아이디(128자)는 칸 안에서 줄을 바꾼다 */
const WRAP = { minWidth: 0, overflowWrap: 'anywhere' } as const;
const Note = ({ msg }: { msg: Msg }) => (msg ? <p style={WRAP} className={`fh-msg${msg.ok ? ' ok' : ''}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p> : null);

/** 설정 묶음(U9-04 시안 u9_1~u9_9 배치): [묶음 이름, [id, 이름, 총괄에게만 보임?, «총괄만» 표시?][]] */
const GROUPS = [
  ['나', [['acct', '계정']]],
  ['현장', [['users', '사용자와 권한', true, true], ['net', '현장 연결'], ['crowd', '현장 혼잡 시간']]],
  ['로봇과 안전', [['robot', '로봇'], ['safety', '안전'], ['alert', '알림'], ['clip', '기록과 클립']]],
  ['화면과 조작', [['ctl', '조작'], ['view', '표시'], ['demo', '데모 로봇 표시', false, true]]],
  ['기기', [['sys', '시스템']]],
] as const satisfies readonly (readonly [string, readonly (readonly [string, string, boolean?, boolean?])[]])[];
type Tab = (typeof GROUPS)[number][1][number][0];
/** 폰 흐름 4 판 설정 왼쪽 줄(시안 set1 · set2 setNav 그대로): 나(계정 · 알림 · 밝기) · 현장(사용자와 권한 · 현장 연결) · 로봇과 안전(로봇). 밝기 = 「표시」 칸 */
const GROUPS_V4 = [
  ['나', [['acct', '계정'], ['alert', '알림'], ['view', '밝기']]],
  ['현장', [['net', '현장 연결']]],
] as const satisfies readonly (readonly [string, readonly (readonly [Tab, string, boolean?, boolean?])[]])[];
const V4_TABS = new Set<Tab>(GROUPS_V4.flatMap(([, ts]) => ts.map((t) => t[0])));
const V4_IC: Partial<Record<Tab, JSX.Element>> = {
  acct: <><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></>,
  alert: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>,
  view: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
  net: <path d="M12 20h.01M2 8.82a15 15 0 0 1 20 0M5 12.86a10 10 0 0 1 14 0M8.5 16.43a5 5 0 0 1 7 0" />,
  robot: P4I.dog,
};
/** 서버 값이 없는 항목: 이름 + 까닭 한 줄. 켜고 끄는 척하는 칸은 두지 않는다 */
const Later = ({ items, label }: { label: string; items: [string, string][] }) => <section className="lv-card" aria-label={label}>
  {(items.length > 1 || items[0][0] !== label) && <h2>{label}</h2>}
  {items.map(([name, why]) => <div key={name} className="st-later" data-later><b>{name}</b><span className="st-note" data-why>{why}</span></div>)}
</section>;

/** 시뮬 탭에서 고를 모델: 등록부(mobile/sim/policy-modes.js) 정식 id·이름. go2-demo 는 명령·물리 없는 보기 전용이라 고칠 값이 없어 뺀다.
 *  등록부에 실기로 도는 모델이 없어 실기 탭은 «공통»만 보인다 */
/** nvidia-demo = 시뮬 기본 걷기 정책(등록부 DEFAULT_POLICY_ID · policy_v2 · 옛 이름 foothold-v2). 화면 이름은 회사 이름(nvidia) 대신 「기본 걷기」(mai 02:16 · W127) */
export const SIM_MODELS = [['nvidia-demo', '기본 걷기'], ['ame2-demo', 'AME-2'], ['start-demo', 'START']] as const;

/** 로봇이 0대여도 열리는 탭이라 Ctx 전체가 아니라 필요한 것만 받는다. 고른 탭은 화면 상태(주소 #해시 아님).
 *  묶음은 늘 그려 두고 hidden 으로만 숨긴다. 탭을 바꿔도 쓰던 칸·한 번만 보이는 임시 비밀번호가 사라지지 않게 */
export function Settings(c: Pick<Ctx, 'user' | 'setMe' | 'refresh' | 'cancel'> & { only?: string[]; /** 폰 4 판 한 페이지(‹ = 홈) */ v4?: { home: () => void; light: boolean } }) {
  const GROUPS_ = (c.v4 ? GROUPS_V4 : GROUPS) as unknown as typeof GROUPS;
  const admin = c.user.role === 'ORG_ADMIN', [tab, setTab] = useState<Tab>('acct'), org = useOrg(c.cancel), light = useTheme()[1];
  const [voiceGuide, setVoiceGuide] = useState(false);
  const guideEntry = useRef<HTMLButtonElement>(null);
  const go = (id: Tab) => { setVoiceGuide(false); setTab(id); };
  // 폰 판(!only): 서버 값이 없어 보일 것이 없는 「시스템」 묶음은 뺌(빈 묶음 · 「서버 값이 아직 없습니다」 개발자 말 없음 · W187)
  const shown = (id: string) => !!c.only || id !== 'sys';
  const TABS = GROUPS_.flatMap(([, ts]) => ts.filter((t) => (admin || !t[2]) && shown(t[0])).map(([id, name]) => [id, name] as [Tab, string]));
  // 탭 목록 키(WAI-ARIA tabs): ←/→ 앞뒤(끝에서 돌아감), Home/End 처음·끝 — 고르면서 초점도 옮긴다
  // 고른 항목을 보이는 곳으로(좁은 화면 가로 한 줄에서 밖에 있던 항목). 처음 열 때는 밀지 않는다
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } document.getElementById(`st-t-${tab}`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [tab]);
  // 운영자의 화살표 · Home · End 는 «총괄만» 항목을 건너뛴다 (누르면 열리기는 함)
  const KEYS = GROUPS_.flatMap(([, ts]) => ts.filter((t) => (admin || !t[3]) && shown(t[0])).map(([id]) => id as Tab));
  const key = (e: KeyboardEvent) => {
    // 눌러서 연 «총괄만» 항목에서도 화면 순서대로 앞뒤를 찾는다
    const at = (id: Tab) => TABS.findIndex(([t]) => t === id), p = at(tab);
    const after = KEYS.filter((id) => at(id) > p), before = KEYS.filter((id) => at(id) < p);
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? after[0] ?? KEYS[0] : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? before[before.length - 1] ?? KEYS[KEYS.length - 1]
      : e.key === 'Home' ? KEYS[0] : e.key === 'End' ? KEYS[KEYS.length - 1] : null;
    if (!to) return;
    e.preventDefault(); go(to); document.getElementById(`st-t-${to}`)?.focus();
  };
  // 폰 판 = 계정 · 알림 · 밝기 · 현장 연결 넷만(팀장 12/06 17:4x 「세부 값은 PC 에서」 · 사용자와 권한 · 로봇 · 조직 기준값은 PC 설정). 다른 묶음은 그리지도 않는다
  const panel = (id: Tab, kids: ReactNode) => (c.v4 && !V4_TABS.has(id) ? null : c.only ? c.only.includes(id) && <div className="st-grid" data-only-panel={id}>{kids}</div>
    : <div className="st-grid" role="tabpanel" id={`st-p-${id}`} aria-labelledby={`st-t-${id}`} hidden={tab !== id}>{kids}</div>);
  const editWhy = 'st-edit-why';
  const showsOrgValues = (c.only ?? [tab]).some((id) => ['robot', 'safety', 'ctl', 'demo'].includes(id)
    || (id === 'clip' && org.saved?.clip_retention_days != null)) && !voiceGuide;
  const card = (p: Omit<CardProps, 'org' | 'admin' | 'cancel'>) => <OrgCard org={org} admin={admin} cancel={c.cancel} whyId={editWhy} {...p} />;
  const orgPanel = (page: OrgPageId) => panel(page, <div className={`proto u9 st-org${light ? ' light' : ''}`} data-u9={page}>
    <OrgPanels page={page} org={org} user={c.user} refresh={c.refresh} cancel={c.cancel} phoneWhy={editWhy} />
  </div>);
  // 고른 모델의 카드는 처음 고를 때 그려 두고 hidden 으로만 숨긴다 — 모델을 오가도 쓰던 칸이 사라지지 않게(탭과 같은 방식). '' = 공통
  const [model, setModel] = useState(''), [opened, setOpened] = useState<string[]>([]);
  const pickModel = (m: string) => { setModel(m); if (m && !opened.includes(m)) setOpened([...opened, m]); };
  const simCards = (m: string) => <div key={m} className="st-scope" data-model={m || undefined} hidden={model !== m}>
    {card({ id: 'simcap', model: m, label: '시뮬 속도 상한', fields: SIM_CAP })}
    {card({ id: 'siminput', model: m, label: '조종 입력 · 시뮬 임무', fields: SIM_INPUT })}
    {card({ id: 'simview', model: m, label: '표시', fields: SIM_VIEW })}
  </div>;
  const page = <div className="st">
    {!c.only && <div className="st-tabs st-side" role="tablist" aria-label="설정 묶음" onKeyDown={key}>
      {GROUPS_.filter(([, ts]) => ts.some((t) => shown(t[0]))).map(([g, ts]) => <Fragment key={g}><span className="st-group" aria-hidden="true" data-st-group>{g}</span>
        {ts.filter((t) => (admin || !t[2]) && shown(t[0])).map(([id, name, , only]) => <button key={id} type="button" role="tab" id={`st-t-${id}`} aria-controls={`st-p-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => go(id)}>{c.v4 && V4_IC[id] && <P4Icon s={16}>{V4_IC[id]!}</P4Icon>}{name}{only && <span className="st-only" aria-hidden="true">총괄만</span>}</button>)}
      </Fragment>)}
    </div>}
    <div className="st-body">
    {org.err && <p className="fh-msg" role="alert">{org.err}</p>}
    {!admin && org.saved && showsOrgValues &&
      <p id={editWhy} className="fh-why" data-st-edit-note>이 설정은 총괄 운영 관리자만 바꿀 수 있습니다.</p>}
    {panel('acct', <MyInfo user={c.user} setMe={c.setMe} cancel={c.cancel} />)}
    {admin && panel('users', <Accounts me={c.user} cancel={c.cancel} />)}
    {panel('net', tab === 'net' && <Network admin={admin} cancel={c.cancel} mobile />)}
    {panel('crowd', tab === 'crowd' && <Crowd admin={admin} cancel={c.cancel} mobile />)}
    {orgPanel('robot')}
    {orgPanel('safety')}
    {panel('alert', <>
      {tab === 'alert' && <section className="lv-card"><PushSettings cancel={c.cancel} /></section>}
      {tab === 'alert' && <section className="lv-card">
        <h2>받을 알림</h2>
        <NotificationPreferences cancel={c.cancel} />
      </section>}
    </>)}
    {orgPanel('clip')}
    {panel('ctl', <>
      <div className="st-ctl" hidden={voiceGuide}>
        {!c.only && <ControlsGuide />}
        <section className="lv-card st-voice-entry" aria-label="음성">
          <h2>음성</h2>
          <button type="button" className="btn" ref={guideEntry} data-open-voice-guide onClick={() => setVoiceGuide(true)}>음성 명령</button>
        </section>
        <div className="st-modelbar">
          <div className="st-tabs" role="group" aria-label="값을 고칠 모델">
            {[['', '공통'] as const, ...SIM_MODELS].map(([id, name]) => <button key={id} type="button" aria-pressed={model === id} onClick={() => pickModel(id)}>{name}</button>)}
          </div>
          <p className="st-note">조종 모드와 연결 방식에 따라 속도가 더 낮을 수 있습니다.</p>
        </div>
        {simCards('')}
        {SIM_MODELS.filter(([id]) => opened.includes(id)).map(([id]) => simCards(id))}
      </div>
      {voiceGuide && <section className="lv-card st-voice-guide">
        <button type="button" className="btn" data-close-voice-guide ref={(button) => button?.focus()} onClick={() => {
          setVoiceGuide(false);
          requestAnimationFrame(() => guideEntry.current?.focus());
        }}>조작으로 돌아가기</button>
        <VoiceGuide />
      </section>}
    </>)}
    {panel('view', c.v4 ? <ThemeCardV4 /> : <>
      <ThemeCard />
      <LanguageCard />
    </>)}
    {panel('demo', card({ id: 'demo', label: '데모 로봇 표시', fields: DEMO }))}
    {c.only && panel('sys', <Later label="시스템" items={[['서버 · 앱 정보', '서버 주소 · 버전 · 점검 결과는 아직 받을 수 없습니다.']]} />)}
    </div>
  </div>;
  if (!c.v4) return page;
  return <section className={`p4 p4-set${c.v4.light ? ' L' : ' D'}`} aria-label="설정" data-p4="settings">
    <P4Head back={c.v4.home} label="홈으로" title={<h1>설정</h1>} right={<span className="p4-me"><i>나</i>{c.user.name}</span>} />
    <div className="p4-body">{page}</div>
  </section>;
}

type VoiceOutputMode = 'body' | 'app';
function VoiceOutput({ org, admin, cancel }: { org: Org; admin: boolean } & Cancel) {
  const en = useLang() === 'en';
  const label = en ? 'Voice reply output' : '대답 소리 출력';
  const selected = org.saved && 'voice_reply_output' in org.saved ? org.saved.voice_reply_output : null;
  const value = selected === 'body' || selected === 'app' ? selected : null;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Msg>(null);
  const save = async (output: VoiceOutputMode) => {
    setBusy(true);
    setMessage(null);
    try {
      const patch = { voice_reply_output: output };
      const saved = await api.saveSettings(patch as typeof patch & OrgSettingsPatch, cancel);
      if (!('voice_reply_output' in saved) || saved.voice_reply_output !== output) {
        setMessage({ text: en ? 'The server did not confirm the output setting.' : '서버가 출력 설정 저장을 확인하지 않았습니다.' });
        return;
      }
      org.put(saved);
      setMessage({ text: en ? 'Saved.' : '저장했습니다.', ok: true });
    } catch (error) {
      if ((error as ApiFail).code !== 'CANCELED') setMessage({ text: failText(error) });
    } finally { setBusy(false); }
  };
  const options = [
    { value: 'body', label: en ? 'Robot speaker (default)' : '본체 스피커 (기본)' },
    { value: 'app', label: en ? 'App' : '앱' },
  ];
  return <section className="u9-sub st-voice-output" aria-label={label}>
    <div className="rw"><div>{label}</div>
      <span className="r">{value ? <Pick style={{ width: 230 }} label={label} value={value} items={options} disabled={!admin || busy}
        onChange={(v) => { if (v === 'body' || v === 'app') void save(v); }} />
        : org.saved && <span className="mu2" data-none>{en ? 'Default' : NO_VALUE}</span>}</span></div>
    <Note msg={message} />
  </section>;
}

/** 화면 밝기(U9-03): 머리 메뉴 밝기 단추와 같은 값(theme.tsx). 어느 쪽에서 바꿔도 둘 다 바뀐다 */
function ThemeCard() {
  const [p] = useTheme();
  return <section className="lv-card" aria-label="화면 밝기">
    <h2>화면 밝기</h2>
    <div className="st-theme" role="radiogroup" aria-label="화면 밝기 고르기">
      {THEMES.map(([v, name]) => <label key={v} className="st-sw"><span>{name}</span><input type="radio" name="st-theme" value={v} checked={p === v} onChange={() => setThemePref(v)} /></label>)}
    </div>
    <p className="st-note">이 기기에만 기억 · 메뉴의 밝기와 같은 값</p>
  </section>;
}

/** 4 판 밝기(시안 set2): 밝음 · 어둠 · 기기 따라 세 칸 · 고른 칸 = 초록 테 · 값은 theme setThemePref(메뉴 밝기와 같은 값) */
const V4_THEMES = [['light', '밝음', V4_IC.view!], ['dark', '어둠', <path key="m" d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />], ['system', '기기 따라', <><rect key="r" x="7" y="2" width="10" height="20" rx="2" /><path key="l" d="M11 18h2" /></>]] as const;
function ThemeCardV4() {
  const [p] = useTheme();
  return <div className="p4-theme">
    <b className="p4-sh">화면 밝기</b>
    <span className="p4-mu p4-small b">로그인부터 조종까지 모든 화면이 같은 밝기로 바뀝니다. 이 폰에만 기억합니다.</span>
    <div className="p4-thg" role="radiogroup" aria-label="화면 밝기 고르기">
      {V4_THEMES.map(([v, name, ic]) => <button key={v} type="button" role="radio" aria-checked={p === v} className={`p4-thc${p === v ? ' on' : ''}`} data-theme-pick={v} onClick={() => setThemePref(v)}>
        <span className={`p4-thp t-${v}`}><i /><i /></span>
        <span className="p4-row p4-thn"><P4Icon s={15}>{ic}</P4Icon>{name}<span className="p4-sp" />{p === v && <span className="p4-thk"><P4Icon s={15}>{P4I.check}</P4Icon></span>}</span>
      </button>)}
    </div>
  </div>;
}

function LanguageCard() {
  const language = useLang();
  return <section className="lv-card" aria-label="언어">
    <h2>언어</h2>
    <div role="radiogroup" aria-label="언어">
      {(['ko', 'en'] as const).map((value) => <label key={value} className="st-sw">
        <span lang={value} translate="no">{value === 'ko' ? '한국어' : 'English'}</span>
        <input type="radio" name="st-language" value={value} checked={language === value} onChange={() => setLang(value)} />
      </label>)}
    </div>
  </section>;
}

/** 고정 안전값(로봇 · 서버 코드에 묶인 값 · 보기만). 입력 · 출력 끊김은 에이전트 sink DEADLINE_S 0.30 하나라 한 줄(W179: 「출력 마감」 개발자 말 뺌) */
const FIXED: [string, string][] = [['입력이나 로봇 출력이 끊기면 정지', '0.3 초 뒤'], ['PC 로 실기 조종', '담당·연결·전체 스위치']];
/** PC 조종 고정 값 = 서버 경유 고정 명령(조직 상한으로 늘리거나 비례 조정하지 않는다). 가속 · 멈춤 = 에이전트 sink SERVER_RAMP_S 2.0(세 축 모두) · SERVER_BRAKE_S 0.30.
 *  PC 는 늘 이 돌기 값을 보내므로 회전 상한을 이보다 낮추면 PC 회전 단추가 꺼진다(최대 회전 칸 글) */
const SERVER_CMD: [string, ReactNode][] = [['앞뒤', '1.5 m/s'], ['옆걸음', '1.0 m/s'], ['돌기', <>{REAL_CAPS.real_max_wz} 라디안/초</>], ['최고 속도까지', '2 초'], ['떼면 멈춤', '0.3 초 안']];
const SPEED_NOTE = '0 이면 그 방향 끔 · 로봇 상한 안에서만 · 고정 명령이 이 값보다 빠르면 STOP';
const LOCK = <svg className="ic" viewBox="0 0 24 24" style={{ width: '14px', height: '14px' }} aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2" ry="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" /></svg>;

/** 조직 값(05 API §8 GET·PATCH /org/settings). 범위는 계약(apps/contracts/models.py OrgSettingsPatch)과 같게 — 검사는 서버가 한다.
 *  kind: 기본 숫자 칸, range = 미끄럼 막대, switch = 켜고 끄기. int = 정수만. cap = 시뮬 모드·연결 상한 안에서만 */
type Field = { key: keyof OrgSettings; label: string; unit: string; min: number; max: number; step: number; kind?: 'range' | 'switch'; hint?: string };
const num = (key: keyof OrgSettings, label: string, unit: string, min: number, max: number, step: number, more: Partial<Field> = {}): Field => ({ key, label, unit, min, max, step, ...more });
const COMMON = [
  num('battery_low_pct', '배터리 부족 기준', '%', 5, 50, 1),
  num('run_min_battery_pct', '실행 시작 최소 배터리', '%', 10, 90, 1),
  num('deviation_m', '경로 이탈 거리', 'm', 0.5, 5, 0.1),
];
/** 클립 보관(서버 단위 6 df5f78ed): 값을 저장한 조직만 서버가 10 분마다 사건 시각이 이보다 오래된 영상 파일을 지운다(사건 기록은 남음).
 *  저장하기 전에는 지우지 않는다 · GET 의 30 은 보이기 기본값일 뿐. 그래서 같은 30 도 «저장» 으로 보낼 수 있고(always), 보내기 전에 되돌릴 수 없다는 확인을 받는다 */
/** B5 12/02(팀장): 기간이 지난 클립은 사용자에게 지워진 것으로 보이고 서버 파일은 남는다(서버 clip_retention.DELETE_FILES 꺼 둠 · 10 분마다 정리) */
const CLIP = [num('clip_retention_days', '보관 기간', '일', 1, 365, 1, { hint: '기간이 지난 영상은 기록에서 지움' })];
export const clipWarn = (n: unknown) => `저장하면 ${n} 일보다 오래된 영상이 기록에서 지워집니다.`;
const DEMO = [num('show_demo_label', '데모 로봇에 「데모」 표시', '', 0, 1, 1, { kind: 'switch' })];
const LEASE = [
  num('lease_request_timeout_s', '조종권 요청 응답 시간', '초', 5, 30, 1),
  num('link_loss_wait_s', '연결 끊김 대기 시간', '초', 0, 30, 1, { hint: '임무 중 끊기면 이 시간 뒤 멈춤 · 최소 3 초' }),   // 에이전트 session: 임무 RUNNING 중 서버가 이 시간 이상 조용하면 core.stop · 임무 PAUSED(LINK_LOSS_TIMEOUT) · 잠그지 않음 · 손 조종 · 목표점은 이 값과 관계없이 3 초
];
const REAL = [
  num('real_max_vx', '최대 전진 속도', 'm/s', 0, 1.5, 0.05, { hint: '기본 1.5' }),
  num('real_max_vx_back', '최대 후진 속도', 'm/s', 0, 1.5, 0.05, { hint: '기본 1.5' }),
  num('real_max_vy', '최대 옆걸음', 'm/s', 0, 1, 0.05, { hint: '기본 1.0' }),
  num('real_max_wz', '최대 회전', '라디안/초', 0, REAL_CAPS.real_max_wz, 0.05, { hint: `기본 ${REAL_CAPS.real_max_wz} · 낮추면 PC 회전 단추 꺼짐` }),
  num('real_no_fast_server_drive', 'PC 조종 빠른 이동 끄기', '', 0, 1, 1, { kind: 'switch', hint: '켜면 PC 조종 1.5 m/s 이동은 STOP · 돌기와 정지는 그대로' })];
const SIM_CAP = [
  num('sim_max_vx', '최대 전진 속도', 'm/s', 0.2, 1.5, 0.05, { kind: 'range', hint: '기본 1.5 · AME-2 는 적용 안 됨' }),
  num('sim_min_vx', '최소 이동 속도', 'm/s', 0, 0.5, 0.05, { kind: 'range', hint: '기본 0.2' }),
  num('sim_max_vy', '최대 옆걸음', 'm/s', 0, 0.5, 0.05, { kind: 'range', hint: '기본 0.5' }),
  num('sim_max_wz', '최대 회전', '라디안/초', 0, 1.2, 0.05, { kind: 'range', hint: '기본 1.2' }),
];
/** 안전 속도 한도 표의 시뮬 열(B5 · 미끄럼 막대 대신 실기 열과 같은 숫자 칸) */
const SIM_CAP_NUM = SIM_CAP.map((f) => ({ ...f, kind: undefined }));
/** 칸이 없는 자리(글) = 그 칸에 실제로 적용되는 값(팀장 빈 칸 규칙 · 「없음」 대신) */
const SPEED_ROWS: [string, string, Field | string, Field | string][] = [
  ['최대 전진 속도', '실기 0~1.5 · 시뮬 0.2~1.5 m/s', REAL[0], SIM_CAP_NUM[0]],
  ['최대 후진 속도', '실기 0~1.5 m/s · 시뮬은 전진 값을 씀', REAL[1], '전진 값 씀'],
  ['최대 옆걸음', '실기 0~1 · 시뮬 0~0.5 m/s', REAL[2], SIM_CAP_NUM[2]],
  ['최대 회전', `실기 0~${REAL_CAPS.real_max_wz} · 시뮬 0~1.2 라디안/초 · 실기를 낮추면 PC 회전 단추 꺼짐`, REAL[3], SIM_CAP_NUM[3]],
  ['최소 이동 속도', '시뮬 0~0.5 m/s · 이보다 느린 명령은 0', '로봇 자체 값', SIM_CAP_NUM[1]],
];
const SIM_INPUT = [
  num('sim_key_vx', '키보드 전진 속도', 'm/s', 0.1, 1.5, 0.05, { hint: '기본 1.5' }),
  num('stick_deadzone', '스틱 데드존', '', 0, 0.5, 0.01),
  num('sim_runner_vx', '시뮬 임무 최대 전진', 'm/s', 0.1, 1.5, 0.05),
  num('sim_runner_wz', '시뮬 임무 최대 회전', '라디안/초', 0.1, 1, 0.05),
];
const SIM_VIEW = [num('lidar_view_m', '라이다 표시 거리', 'm', 1, 30, 1)];
/** 화면 요청은 모두 로그인 세션의 취소 신호(cancel)를 넘긴다 — 세션이 끝난 뒤 온 답(401 포함)은 api 가 버린다 */
type Cancel = { cancel?: AbortSignal };
const range = (f: Field) => `${f.min}~${f.max}${f.unit ? ` ${f.unit}` : ''}`;
/** 서버 교차 검사(models.py OrgSettings.simulation_speed_order) 문구 → 걸린 칸들. 칸 옆에 그 문구를 보인다 */
const CROSS: [string, (keyof OrgSettings)[]][] = [['최소 전진', ['sim_min_vx', 'sim_max_vx']], ['키보드 전진', ['sim_key_vx', 'sim_max_vx']]];
/** 서버 모델 오류 문구는 «모델 id: 문장» — 고치는 모델 자신이면 id 를 떼고, 다른 모델(공통 값을 바꿔 그 모델 실효값이 깨진 422)이면 화면 이름으로 안내한다 */
const modelMessage = (text: string, mine?: string) => {
  const hit = SIM_MODELS.find(([id]) => text.startsWith(`${id}: `));
  if (!hit) return text;
  const rest = text.slice(hit[0].length + 2);
  return hit[0] === mine ? rest : `${hit[1]} 모델 값과 맞지 않아 저장하지 못했습니다. ${rest}`;
};

type Org = ReturnType<typeof useOrg>;
/** 조직 값 한 벌(GET 한 번) — 카드마다 자기 칸만 저장하고, 저장된 값은 시뮬 조종에도 바로 알린다(phone.ts simTune) */
function useOrg(cancel?: AbortSignal) {
  const [saved, setSaved] = useState<OrgSettings | null>(null), [err, setErr] = useState('');
  useEffect(() => { api.settings(cancel).then(setSaved, (e: Error) => setErr(e.message)); }, []);
  return { saved, err, put: (s: OrgSettings) => { setSaved(s); simTune(s); } };
}

/** model: 고치는 모델 id(없으면 공통 값). 초안의 null = 저장하면 그 칸을 공통으로 되돌림(모델 칸만) */
/** confirm = 실기 값: 저장 전에 바뀌는 값(지금 → 새 값)을 보이고 «이대로 저장»을 한 번 더 받는다.
 *  always = 값이 같아도 보냄(기본 표시값과 저장한 값이 뜻이 다른 칸) · warn = 확인 단계에 보일 되돌릴 수 없는 일 한 줄 */
type CardProps = { org: Org; admin: boolean; id: string; whyId?: string; model?: string; label: string; note?: string; bad?: string; cap?: boolean; confirm?: boolean; always?: boolean; warn?: (patch: Record<string, number | boolean | null>) => string; fields: Field[] } & Cancel;
/** 조직 값 카드 하나의 초안 · 확인 · 저장 · 서버 거절 표시 */
function useOrgForm({ org, admin, id, whyId, model, confirm, always, warn, fields, cancel }: CardProps) {
  const { saved } = org, [draft, setDraft] = useState<Record<string, string | boolean | null>>({});
  const [msg, setMsg] = useState<Msg>(null), [errs, setErrs] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [check, setCheck] = useState<string | null>(null), [warned, setWarned] = useState('');
  const over: Record<string, number | boolean> = (model && saved?.model_overrides?.[model]) || {};
  const current = (f: Field) => over[f.key] ?? saved?.[f.key] ?? REAL_CAPS[f.key as keyof typeof REAL_CAPS];   // 저장된 실효값(공통 화면이면 공통 값)
  const shown = (f: Field) => {
    const d = draft[f.key];
    if (d != null) return d;
    const v = d === null ? saved?.[f.key] : current(f);
    return f.kind === 'switch' ? !!v : String(v ?? '');
  };
  const value = (f: Field) => { const v = shown(f); return typeof v === 'boolean' ? v : v.trim() === '' ? NaN : Number(v); };
  const pending = (f: Field) => (always && !model) || f.key in draft && (draft[f.key] === null ? f.key in over : value(f) !== current(f));
  const own = (f: Field) => draft[f.key] !== null && (f.key in over || (f.key in draft && value(f) !== saved?.[f.key]));
  const edit = (f: Field, v: string | boolean) => { setDraft({ ...draft, [f.key]: v }); setErrs({ ...errs, [f.key]: '' }); setCheck(null); };
  const say = (f: Field, v: unknown) => (typeof v === 'boolean' ? (v ? '켬' : '끔') : `${v ?? '기본값'}${f.unit ? ` ${f.unit}` : ''}`);
  // 되돌리기도 저장 때 한꺼번에 보낸다 — 최대·최소를 함께 되돌릴 때 중간 상태가 교차 검사에 걸리지 않게
  const back = (f: Field) => { const rest = { ...draft }; delete rest[f.key]; setDraft(f.key in over ? { ...rest, [f.key]: null } : rest); setErrs({ ...errs, [f.key]: '' }); };
  const pre = model ? `${model}-` : '', why = admin ? undefined : whyId ?? `why-${pre}${id}`;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!admin || !saved || busy) return;
    const patch = Object.fromEntries(fields.filter(pending).map((f) => [f.key, draft[f.key] === null ? null : value(f)])) as Record<string, number | boolean | null>;
    setErrs({});
    if (!Object.keys(patch).length) return setMsg({ text: '바뀐 값이 없습니다.', ok: true });
    // 모델 칸의 null 은 «되돌리기»라, 빈 칸(NaN → JSON null)을 보내면 값이 조용히 지워진다 — 보내기 전에 막는다.
    // 확인 카드도 «→ NaN» 확인 대신 칸 옆에 알린다(Codex 검토 R2)
    const empty = model || confirm ? fields.filter((f) => Number.isNaN(patch[f.key])) : [];
    if (empty.length) return setErrs(Object.fromEntries(empty.map((f) => [f.key, `값을 입력하세요. 허용 범위: ${f.label} ${range(f)}`])));
    if (confirm && check === null) { setWarned(warn?.(patch) ?? ''); return setCheck(fields.filter(pending).map((f) => `${f.label} ${say(f, current(f))} → ${draft[f.key] === null ? '공통 값' : say(f, value(f))}`).join(' · ')); }
    setCheck(null); setBusy(true); setMsg(null);
    try { org.put(await api.saveSettings((model ? { model_overrides: { [model]: patch } } : patch) as OrgSettingsPatch, cancel)); setDraft({}); setMsg({ text: '저장했습니다. 다음 실행부터 적용됩니다.', ok: true }); }
    catch (err) {
      // 서버 검사(400·422 VALIDATION)는 어느 칸인지 알려 주지 않는다 — 교차 검사 문구는 걸린 칸 옆, 범위를 벗어난 칸은 그 칸 옆에 허용 범위와 함께
      const text = modelMessage((err as Error).message, model), mine = fields.map((f) => f.key);
      const cross = CROSS.find(([w]) => text.includes(w))?.[1].filter((k) => mine.includes(k)) ?? [];
      const hit = cross.filter((k) => k in patch).length ? cross.filter((k) => k in patch) : cross;
      const bad = fields.filter((f) => typeof patch[f.key] === 'number' && !(patch[f.key] as number >= f.min && patch[f.key] as number <= f.max && (f.step < 1 || Number.isInteger(patch[f.key]))));
      const at: Record<string, string> = hit.length ? Object.fromEntries(hit.map((k) => [k, text]))
        : Object.fromEntries(bad.map((f) => [f.key, `${text} 허용 범위: ${f.label} ${range(f)}${f.step < 1 ? '' : '(정수)'}`]));
      setErrs(at);
      if (!Object.keys(at).length) setMsg({ text });
    } finally { setBusy(false); }
  };
  /** 칸 하나의 aria-describedby(오류 · 총괄만 까닭 · 모델 표) */
  const desc = (f: Field) => [errs[f.key] && `st-e-${pre}${f.key}`, why, model && `st-o-${pre}${f.key}`].filter(Boolean).join(' ') || undefined;
  const tail = (f: Field) => errs[f.key] && <span id={`st-e-${pre}${f.key}`} className="fh-msg" role="alert">{errs[f.key]}</span>;
  const tagText = (f: Field) => <>{own(f) ? '이 모델 값' : `공통 값 사용(${saved?.[f.key] ?? '기본값'}${f.unit ? ` ${f.unit}` : ''})`}{pending(f) && ' · 저장 전'}</>;
  return { saved, msg, errs, busy, check, setCheck, warned, shown, own, edit, back, pre, why, save, desc, tail, tagText };
}

/** 폰 설정(옛 판 카드). PC 설정 u9 는 OrgCardU9 */
function OrgCard(p: CardProps) {
  const { admin, model, label, note, bad, fields } = p;
  const { saved, msg, errs, busy, check, setCheck, warned, shown, own, edit, back, pre, why, save, desc, tail, tagText } = useOrgForm(p);
  const row = (f: Field) => {
    const v = shown(f), er = errs[f.key], d = desc(f);
    const hint = f.key === 'sim_max_vx' ? '기본 1.5 · AME-2에서는 이 값이 속도를 제한하지 않습니다' : f.hint;
    if (f.kind === 'switch') return <div key={f.key} className="st-sw-wrap">
      <label className="st-sw"><span>{f.label}</span>
        <input type="checkbox" role="switch" name={f.key} checked={v === true} disabled={!admin} aria-describedby={[`st-h-${f.key}`, d].filter(Boolean).join(' ')} onChange={(e) => edit(f, e.target.checked)} /></label>
      <span id={`st-h-${f.key}`} className="st-note">{f.hint}</span>{tail(f)}</div>;
    const head = <span className="st-lab">{f.label} <span className="lbl">({range(f)}{hint && <>, {hint}</>})</span></span>;
    if (f.kind === 'range') return <label key={f.key} className="fh-field">{head}
      <span className="st-rng"><input type="range" name={f.key} min={f.min} max={f.max} step={f.step} value={String(v)} disabled={!admin || simOut(v, '') === NO_VALUE} aria-describedby={d} onChange={(e) => edit(f, e.target.value)} />
        <output>{simOut(v, f.unit)}</output></span>{tail(f)}</label>;
    return <label key={f.key} className="fh-field">{head}
      <span className="st-unit"><input className="inp" name={f.key} type="number" inputMode="decimal" min={f.min} max={f.max} step={f.step} readOnly={!admin} aria-describedby={d}
        aria-invalid={er ? true : undefined} value={String(v)} onChange={(e) => edit(f, e.target.value)} />{f.unit && <span className="lbl">{f.unit}</span>}</span>{tail(f)}</label>;
  };
  // 모델 칸: 이 칸 값이 어디서 오는지 + 되돌리기
  const modelRow = (f: Field) => <div key={f.key} className="st-ov-wrap">{row(f)}
    <div className="st-ov">
      <span id={`st-o-${pre}${f.key}`} className={`st-tag${own(f) ? ' own' : ''}`}>{tagText(f)}</span>
      {admin && own(f) && <button type="button" className="btn" onClick={() => back(f)}>공통으로 되돌리기</button>}
    </div></div>;
  return <section className="lv-card" aria-label={label}>
    <h2>{label}{bad && <> <span className="st-tag bad">{bad}</span></>}</h2>
    {note && <p className="st-note">{note}</p>}
    {saved && <form className="fh-form" onSubmit={save} noValidate>
      {fields.map(model ? modelRow : row)}
      <div className="fh-row">
        {check !== null && <p className="fh-msg warn" role="status" data-save-check>바뀌는 값: {check}</p>}
        {check !== null && warned && <p className="fh-msg warn" role="alert" data-save-warn>{warned}</p>}
        <button type="submit" className="btn pri" disabled={!admin || busy} aria-describedby={why}>{check !== null ? '이대로 저장' : '저장'}</button>
        {check !== null && <button type="button" className="btn" onClick={() => setCheck(null)}>취소</button>}
      </div>
    </form>}
    <Note msg={msg} />
  </section>;
}

// ── 내 정보(모두, 05 §2 PATCH /me · POST /me/password) ──
export const PW_DONE = '비밀번호를 바꿨습니다. 모든 기기에서 로그아웃됐습니다. 새 비밀번호로 다시 로그인하세요.';

function MyInfo({ user, setMe, cancel }: { user: User; setMe: (u: ApiUser) => void } & Cancel) {
  const [name, setName] = useState(user.name), [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(false);
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    const v = name.trim();
    if (busy) return;
    if (!v) return setMsg({ text: '이름을 입력하세요.' });
    if (v === user.name) return setMsg({ text: '바뀐 값이 없습니다.', ok: true });
    setBusy(true);
    try { const u = await api.saveMe({ display_name: v }, cancel); setMe(u); setName(u.display_name); setMsg({ text: '이름을 바꿨습니다.', ok: true }); }
    catch (err) { setMsg({ text: (err as ApiFail).message }); }
    finally { setBusy(false); }
  };
  // 성공하면 서버가 지금 기기까지 모든 세션을 끝낸다(05 §2) — 다음 요청이 401 이 되기 전에 바로 로그인 화면으로
  const change = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget), cur = String(f.get('current')), next = String(f.get('next'));
    if (!cur || !next) return setMsg({ text: '현재 비밀번호와 새 비밀번호를 입력하세요.' });
    if (/\s/.test(next)) return setMsg({ text: '비밀번호에 공백을 넣을 수 없습니다.' });
    if (next !== String(f.get('again'))) return setMsg({ text: '새 비밀번호 두 칸이 서로 다릅니다.' });
    setBusy(true); setMsg(null);
    try { await api.password({ current_password: cur, new_password: next }, cancel); expireAuth(PW_DONE); }
    catch (err) { setMsg({ text: (err as ApiFail).message }); setBusy(false); }
  };
  return <section className="lv-card" aria-label="내 정보">
    <h2>내 정보</h2>
    <form className="fh-form" onSubmit={rename} noValidate>
      <label className="fh-field"><span>내 이름</span><input className="inp" name="display_name" maxLength={128} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <div className="fh-row"><button type="submit" className="btn pri" disabled={busy}>이름 저장</button></div>
    </form>
    <form className="fh-form" onSubmit={change} noValidate aria-label="비밀번호 바꾸기">
      <h2>비밀번호 바꾸기</h2>
      <label className="fh-field"><span>현재 비밀번호</span><input className="inp" name="current" type="password" autoComplete="current-password" maxLength={1024} /></label>
      <label className="fh-field"><span>새 비밀번호</span><input className="inp" name="next" type="password" autoComplete="new-password" maxLength={1024} /></label>
      <label className="fh-field"><span>새 비밀번호 다시</span><input className="inp" name="again" type="password" autoComplete="new-password" maxLength={1024} /></label>
      <span className="lbl">비밀번호에 공백을 넣을 수 없습니다.</span>
      <div className="fh-row"><button type="submit" className="btn pri" disabled={busy}>비밀번호 바꾸기</button><span className="lbl">바꾸면 모든 기기에서 로그아웃됩니다.</span></div>
    </form>
    <Note msg={msg} />
  </section>;
}

// ── 계정 관리(총괄, 05 §2 /users · /users/{id}/sessions) ──
/** 409 는 code 로 이 화면에 맞는 문구(05 §1.4 — code 는 분기용). 그 밖은 서버 문장 그대로 */
export const LAST_ADMIN = '남은 총괄 계정이 이 계정 하나뿐이라 잠그거나 지우거나 운영 관리자로 바꿀 수 없습니다. 다른 총괄 계정을 먼저 만드세요.';
export const HAS_ROBOTS = '담당 로봇이 있어 지울 수 없습니다. 로봇의 담당자를 먼저 바꾸세요.';
export const TAKEN = '같은 아이디가 이미 있습니다(지운 계정 포함). 다른 아이디를 쓰세요.';
export const failText = (e: unknown, conflict?: string) => {
  const f = e as ApiFail;
  return f.code === 'LAST_ORG_ADMIN' ? LAST_ADMIN : f.code === 'VERSION_CONFLICT' && conflict ? conflict : f.message;
};
const SELF = '내 계정은 잠그거나 지우거나 역할을 바꿀 수 없습니다. 다른 총괄에게 부탁하세요.';

const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
/** 임시 비밀번호 12자(헷갈리는 0·O·1·l·I 뺌). 서버는 1~1024자만 검사한다(05 §1.2 — 최소 길이·복잡도 정책은 미정) */
export const tempPassword = () => Array.from(crypto.getRandomValues(new Uint32Array(12)), (n) => ABC[n % ABC.length]).join('');

function Accounts({ me, cancel }: { me: User } & Cancel) {
  const [list, setList] = useState<ApiUser[] | null>(null), [sel, setSel] = useState(''), [msg, setMsg] = useState<Msg>(null);
  const [adding, setAdding] = useState(false), [made, setMade] = useState<{ name: string; username: string; pw: string } | null>(null);
  const [showLocked, setShowLocked] = useState(false);
  const en = useLang() === 'en';
  useEffect(() => { api.users(cancel).then(setList, (e: ApiFail) => setMsg({ text: e.message })); }, []);
  // 내 이름은 «내 정보»에서만 바꾼다(편집기 하나) — 목록의 내 줄은 그 값
  const rows = list?.filter((u) => u.locked === showLocked).map((u) => (u.id === me.id ? { ...u, display_name: me.name } : u));
  const lockedCount = list?.filter((u) => u.locked).length ?? 0;
  const cur = rows?.find((u) => u.id === sel);
  const put = (u: ApiUser) => setList((l) => l && l.map((x) => (x.id === u.id ? u : x)));
  return <>
    <section className="lv-card" aria-label="계정">
      <div className="fh-row"><h2 className="fh-grow">계정{rows ? ` (${rows.length})` : ''}</h2>
        {!adding && <button type="button" className="btn pri" onClick={() => { setAdding(true); setMade(null); setMsg(null); }}>새 계정</button>}</div>
      {adding && <NewAccount cancel={cancel} close={() => setAdding(false)} done={(u, pw) => { setList((l) => [...(l ?? []), u]); setAdding(false); setShowLocked(false); setMade({ name: u.display_name, username: u.username, pw }); setSel(u.id); }} />}
      {made && <TempPassword {...made} close={() => setMade(null)} />}
      {rows && <ul className="fh-list">{rows.map((u) => <li key={u.id}>
        <button type="button" aria-pressed={u.id === sel} style={{ flexWrap: 'wrap' }} onClick={() => { setSel(u.id); setMsg(null); }}>
          <span style={WRAP} translate="no"><b>{u.display_name}</b> <span className="mono">{u.username}</span></span><span className="fh-grow">{u.role === 'ORG_ADMIN' ? '총괄' : '운영자'}{u.id === me.id ? ' · 나' : ''}</span>
          {u.locked && <Chip tone="bad" text="잠김" />}<span className="lbl">{en ? `Assigned robots: ${u.robot_ids.length}` : `로봇 ${u.robot_ids.length}대`}</span>
        </button></li>)}</ul>}
      {(lockedCount > 0 || showLocked) && <button type="button" className="btn" aria-expanded={showLocked} onClick={() => {
        setShowLocked(!showLocked);
        setSel('');
        setMsg(null);
      }}>{showLocked ? '활성 계정 보기' : '잠긴 계정 보기'}</button>}
      <Note msg={msg} />
    </section>
    {cur && <Account key={cur.id} u={cur} self={cur.id === me.id} put={put} cancel={cancel}
      gone={(text) => { setList((l) => l && l.filter((x) => x.id !== cur.id)); setSel(''); setMsg({ text, ok: true }); }} />}
  </>;
}

function NewAccount({ close, done, cancel }: { close: () => void; done: (u: ApiUser, pw: string) => void } & Cancel) {
  const [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(false);
  const [role, setRole] = useState<Role>('OPERATOR');
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = new FormData(e.currentTarget), username = String(f.get('username')).trim(), display_name = String(f.get('display_name')).trim();
    if (!username || !display_name) return setMsg({ text: '아이디와 이름을 입력하세요.' });
    const pw = tempPassword();
    setBusy(true);
    try { done(await api.createUser({ username, display_name, role, temp_password: pw }, cancel), pw); }
    catch (err) { setMsg({ text: failText(err, TAKEN) }); setBusy(false); }
  };
  return <form className="fh-form" onSubmit={submit} noValidate aria-label="새 계정">
    <label className="fh-field"><span>아이디</span><input className="inp" name="username" autoComplete="off" maxLength={128} autoFocus /></label>
    <label className="fh-field"><span>이름</span><input className="inp" name="display_name" autoComplete="off" maxLength={128} /></label>
    <RolePick value={role} set={setRole} disabled={busy} />
    <div className="fh-row"><button type="submit" className="btn pri" disabled={busy}>만들기</button><button type="button" className="btn" onClick={close}>취소</button>
      <span className="lbl">임시 비밀번호는 만들 때 한 번만 보입니다.</span></div>
    <Note msg={msg} />
  </form>;
}

/** 만든 직후 한 번만 보임 — 닫으면 화면 어디에도 남지 않는다 */
function TempPassword({ name, username, pw, close }: { name: string; username: string; pw: string; close: () => void }) {
  return <Once label="임시 비밀번호" value={pw} close={close} text={`${name}(${username}) 계정을 만들었습니다. 임시 비밀번호를 본인에게 전하세요. 첫 로그인 뒤 내 정보에서 바꿉니다.`} />;
}
/** 한 번만 보이는 비밀 값(임시 비밀번호·로봇 토큰) + 복사. 값은 부른 쪽 상태에만 있고 닫으면 버린다 */
function Once({ label, value, text, close, more }: { label: string; value: string; text: string; close: () => void; more?: string }) {
  const [msg, setMsg] = useState<Msg>(null);
  const copy = () => (navigator.clipboard ? navigator.clipboard.writeText(value) : Promise.reject()).then(
    () => setMsg({ text: '복사했습니다.', ok: true }), () => setMsg({ text: '복사하지 못했습니다. 글자를 직접 골라 복사하세요.' }));
  return <div className="card fh-form" role="group" aria-label={label} style={{ padding: 12 }}>
    <span style={WRAP}>{text}</span>
    <div className="fh-row"><input className="inp mono" readOnly value={value} aria-label={label} style={{ flex: '1 1 160px', width: 'auto', minWidth: 0 }} onFocus={(e) => e.currentTarget.select()} />
      <button type="button" className="btn pri" onClick={copy}>복사</button><button type="button" className="btn" onClick={close}>닫기</button></div>
    <span className="lbl">닫으면 다시 볼 수 없습니다.{more ? ` ${more}` : ''}</span>
    <Note msg={msg} />
  </div>;
}

/** 계정 상세(이름 · 역할 · 잠그기 · 지우기 · 기기). 시안 u9 사용자 표에서 줄을 누르면 뜨는 창에도 쓴다(settingsu9.tsx) */
export function Account({ u, self, put, gone, cancel }: { u: ApiUser; self: boolean; put: (u: ApiUser) => void; gone: (text: string) => void } & Cancel) {
  const [name, setName] = useState(u.display_name), [role, setRole] = useState<Role>(u.role);
  const [ask, setAsk] = useState<'lock' | 'delete' | null>(null), [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<string>, conflict?: string) => {
    if (busy) return;
    setBusy(true); setAsk(null);
    try { setMsg({ text: await f(), ok: true }); } catch (err) { setMsg({ text: failText(err, conflict) }); } finally { setBusy(false); }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const v = name.trim(), patch = { ...(v !== u.display_name && { display_name: v }), ...(role !== u.role && { role }) };
    if (!v) return setMsg({ text: '이름을 입력하세요.' });
    if (!Object.keys(patch).length) return setMsg({ text: '바뀐 값이 없습니다.', ok: true });
    run(async () => { const n = await api.saveUser(u.id, patch, cancel); put(n); setName(n.display_name); setRole(n.role); return '저장했습니다.'; });
  };
  const lock = (locked: boolean) => run(async () => { put(await api.saveUser(u.id, { locked }, cancel)); return locked ? '잠갔습니다. 이 계정의 로그인이 모두 끝났습니다.' : '잠금을 풀었습니다.'; });
  const del = () => { if (busy) return; setBusy(true); setAsk(null); api.deleteUser(u.id, cancel).then(() => gone(`${u.display_name} 계정을 지웠습니다.`), (err) => { setMsg({ text: failText(err, HAS_ROBOTS) }); setBusy(false); }); };
  const why = self ? SELF : null, noDel = self ? SELF : u.robot_ids.length ? HAS_ROBOTS : null;
  return <section className="lv-card" aria-label="계정 상세">
    <div className="fh-row"><h2 className="fh-grow" style={WRAP}>{u.display_name}</h2><span className="mono" style={WRAP}>{u.username}</span>{u.locked ? <Chip tone="bad" text="잠김" /> : <Chip tone="ok" text="사용 중" />}</div>
    {self ? <p className="lv-note">내 이름은 계정에서 바꿉니다.</p> : <form className="fh-form" onSubmit={save} noValidate>
      <label className="fh-field"><span>이름</span><input className="inp" name="display_name" maxLength={128} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <RolePick value={role} set={setRole} disabled={busy} />
      <div className="fh-row"><button type="submit" className="btn pri" disabled={busy}>저장</button></div>
    </form>}
    <div className="fh-row">
      {u.locked ? <button type="button" className="btn" disabled={busy || !!why} aria-describedby={why ? 'why-self' : undefined} onClick={() => lock(false)}>잠금 풀기</button>
        : <button type="button" className="btn" disabled={busy || !!why} aria-describedby={why ? 'why-self' : undefined} onClick={() => setAsk('lock')}>잠그기</button>}
      <button type="button" className="btn" disabled={busy || !!noDel} aria-describedby={self ? 'why-self' : noDel ? 'why-del' : undefined} onClick={() => setAsk('delete')}>지우기</button>
    </div>
    {self && <span id="why-self" className="fh-why" data-why>{SELF}</span>}
    {!self && noDel && <span id="why-del" className="fh-why" data-why>{noDel}</span>}
    {ask && <div className="fh-row" role="group" aria-label="확인">
      <span>{ask === 'lock' ? `${u.display_name} 계정을 잠글까요? 이 사람의 로그인이 모두 끝납니다.` : `${u.display_name} 계정을 지울까요? 이 사람의 로그인이 모두 끝나고 되돌릴 수 없습니다.`}</span>
      <button type="button" className={ask === 'lock' ? 'btn pri' : 'btn bad'} onClick={() => (ask === 'lock' ? lock(true) : del())}>{ask === 'lock' ? '잠그기' : '지우기'}</button>
      <button type="button" className="btn" onClick={() => setAsk(null)}>취소</button>
    </div>}
    <Note msg={msg} />
    <Devices key={String(u.locked)} u={u} cancel={cancel} />
  </section>;
}

const when = (at: string) => new Date(at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
/** 로그인 기기(세션) — 지금 쓰는 것만. 끝난 것은 기록 탭에 남는다 */
function Devices({ u, cancel }: { u: ApiUser } & Cancel) {
  const [list, setList] = useState<Session[] | null>(null), [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(''), [ask, setAsk] = useState<Session | null>(null);
  const load = () => api.sessions(u.id, cancel).then((l) => setList(l.filter((s) => !s.revoked_at && new Date(s.expires_at) > new Date())), (e: ApiFail) => setMsg({ text: e.message }));
  useEffect(() => { load(); }, []);
  const end = (s: Session) => {
    if (busy) return;
    setBusy(s.id); setAsk(null);
    api.endSession(u.id, s.id, cancel).then(() => { setMsg({ text: `${s.device_label} 로그인을 끝냈습니다.`, ok: true }); return load(); }, (e: ApiFail) => setMsg({ text: e.message })).finally(() => setBusy(''));
  };
  return <div className="fh-form" aria-label="로그인 기기">
    <h2>로그인 기기{list ? ` (${list.length})` : ''}</h2>
    {list && !!list.length && <ul className="fh-form" style={{ listStyle: 'none', margin: 0, padding: 0 }}>{list.map((s) => <li key={s.id} className="fh-row">
      <b style={WRAP}>{s.device_label}</b><span className="lbl">{s.client !== 'web' || s.device_label.startsWith('FOOTHOLD 앱') ? '앱' : s.device_label.startsWith('휴대폰') ? '휴대폰' : 'PC'}</span><span className="fh-grow lbl">마지막 사용 {when(s.last_seen_at)}</span>
      <button type="button" className="btn" disabled={!!busy} onClick={() => setAsk(s)}>로그아웃시키기</button></li>)}</ul>}
    {ask && <div className="fh-row" role="group" aria-label="확인">
      <span style={WRAP}>{`${u.display_name}의 ${ask.device_label} 로그인을 끝낼까요? 그 기기는 바로 로그아웃되어 다시 로그인해야 합니다.`}</span>
      <button type="button" className="btn pri" onClick={() => end(ask)}>로그아웃시키기</button>
      <button type="button" className="btn" onClick={() => setAsk(null)}>취소</button>
    </div>}
    <Note msg={msg} />
  </div>;
}

// ── 로봇(05 §3). 실기 로봇 등록·토큰은 총괄 화면에 없다(ROBOT-PAIRING — 운영 관리자가 연결 프로그램 코드로 연결, 상태는 «로봇» 탭).
// 여기는 총괄의 시뮬 로봇 이름만(시뮬 담당·지우기·연결 키는 시뮬 관리자 — 서버 409 SIM_ROBOT_MANAGED·SIM_TOKEN_MANAGED) ──
/** 409 는 code 로 이 화면에 맞는 문구(05 §1.4). 지울 때 조종권·넘김·진행 중 실행이 있으면 VERSION_CONFLICT(apps/server) */
export const ROBOT_IN_USE = '누군가 조종 중이거나 조종권을 넘기는 중, 또는 실행 중이라 지울 수 없습니다. 조종을 끝내거나 실행을 멈춘 뒤 다시 누르세요.';
export const ROBOT_GONE = '이 로봇은 이미 지워졌습니다. 목록을 다시 받았습니다.';
export const ROBOT_BUSY = '서버가 이 로봇의 다른 변경을 처리하는 중입니다. 잠시 뒤 다시 누르세요.';
export const robotFail = (e: unknown) => {
  const f = e as ApiFail;
  return f.status === 409 && ROBOT_409[f.code] ? ROBOT_409[f.code] : f.code === 'VERSION_CONFLICT' ? ROBOT_IN_USE : f.status === 404 ? ROBOT_GONE : f.code === 'SERVER_BUSY' ? ROBOT_BUSY : f.message;
};

/** 담당 고르기: 잠기지 않은 운영 관리자 + «담당 없음». 지금 담당이 목록에 없으면(잠김 등) 그 이름도 둔다 */
function RolePick({ value, set, disabled }: { value: Role; set: (role: Role) => void; disabled?: boolean }) {
  return <div className="fh-field"><span>역할</span><Pick label="역할" value={value} disabled={disabled}
    items={[{ value: 'OPERATOR', label: '운영자' }, { value: 'ORG_ADMIN', label: '총괄' }]} onChange={(v) => set(v as Role)} /></div>;
}

export function OwnerSelect({ ops, value, onChange, current }: { ops: ApiUser[]; value: string; onChange?: (v: string) => void; current?: RobotSummary['owner'] }) {
  const extra = current && !ops.some((u) => u.id === current.id) ? [current] : [];
  return <div className="fh-field"><span>담당 운영 관리자</span><Pick label="담당 운영 관리자" value={value} disabled={!onChange}
    items={[{ value: '', label: '담당 없음' }, ...[...ops, ...extra].map((u) => ({ value: u.id, label: u.display_name }))]}
    onChange={(v) => onChange?.(v)} /></div>;
}

/** 담당 글: 사람 이름(사용자가 넣은 이름)은 영어 판에서도 그대로(translate="no" · M10) */
const Owner = ({ r, className }: { r: RobotSummary; className: string }) => (r.owner ? <span className={className} translate="no">{r.owner.display_name}</span> : <span className={className}>담당 없음</span>);
const SIM_MANAGED = '담당 · 끝내기는 시뮬 탭에서';
function Robots({ refresh, cancel }: { refresh: () => void } & Cancel) {
  const [list, setList] = useState<RobotSummary[] | null>(null), [sel, setSel] = useState(''), [msg, setMsg] = useState<Msg>(null), [pg, setPg] = useState(0);
  // 시뮬 로봇만(데모는 simulation=true 여도 데모 · 종류 판정은 fleetKind 하나 · D23)
  const load = () => api.robots('all', cancel).then((l) => setList(l.filter((r) => fleetKind(r.simulation, r.demo) === 'sim')), (e: ApiFail) => setMsg({ text: e.message }));
  useEffect(() => { load(); }, []);
  // 바꾼 뒤에는 이 목록과 관제·조종 목록(App)을 함께 다시 받는다
  const changed = () => { load(); refresh(); };
  const gone = (text: string) => { setSel(''); setMsg({ text, ok: true }); changed(); };
  // 넘길 것이 있으면 두 대 + 셋째 줄 자리에 쪽 넘김(칸 높이 그대로 · 단추가 움직이지 않음 · pageturn.tsx)
  const per = perWith(list?.length ?? 0, ROBOT_PER);
  const at = Math.min(pg, Math.max(0, Math.ceil((list?.length ?? 0) / per) - 1));
  return <section className="u9-sub" aria-label="로봇">
    <div className="ph"><span className="ttl">시뮬 로봇{list?.length ? ` (${list.length})` : ''}</span></div>
    {list && !list.length && <div className="rw"><span className="mu2" data-none>0 대</span></div>}
    {list && !!list.length && <ul className="u9-list">{list.slice(at * per, at * per + per).map((r) => <li key={r.id}>
      {r.id === sel ? <RobotEdit key={r.id} r={r} cancel={cancel} changed={changed} gone={gone} close={() => setSel('')} />
        : <button type="button" className="rw u9-pickrow" aria-pressed={false} onClick={() => { setSel(r.id); setMsg(null); }}>
          <KindIcon kind="sim" /><b translate="no">{robotName(r)}</b><Owner r={r} className="mu2" /><span className="r mu2">이름 바꾸기</span></button>}</li>)}
      {/* 쪽을 넘겨 마지막 쪽 줄이 모자라도 칸 높이가 그대로이도록 빈 줄로 채운다(한 대만 남은 쪽에서 아래 칸이 올라오던 것 · 12/02 A4) */}
      {list.length > ROBOT_PER && Array.from({ length: per - list.slice(at * per, at * per + per).length }, (_, i) =>
        <li key={`gap-${i}`} aria-hidden="true" data-u9-robot-gap><span className="rw u9-pickrow" style={{ visibility: 'hidden' }}><KindIcon kind="sim" /><b>-</b></span></li>)}</ul>}
    {list && list.length > ROBOT_PER && <div className="turn-box" style={{ height: '56px' }}><Pager n={list.length} per={per} at={at} go={setPg} box /></div>}
    <Note msg={msg} />
  </section>;
}

function RobotEdit({ r, changed, gone, cancel, close }: { r: RobotSummary; changed: () => void; gone: (text: string) => void; close: () => void } & Cancel) {
  const [name, setName] = useState(r.name), [msg, setMsg] = useState<Msg>(null), [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const v = name.trim();
    if (!v) return setMsg({ text: '로봇 이름을 입력하세요.' });
    if (v === r.name) return setMsg({ text: '바뀐 값이 없습니다.', ok: true });
    if (busy) return;
    setBusy(true); setMsg(null);
    try { await api.saveRobot(r.id, { name: v }, cancel); changed(); setMsg({ text: '저장했습니다.', ok: true }); }
    catch (err) { if ((err as ApiFail).status === 404) return gone(ROBOT_GONE); setMsg({ text: robotFail(err) }); }
    finally { setBusy(false); }
  };
  return <section className="u9-redit" aria-label="로봇 설정">
    <form className="rw" onSubmit={save} noValidate><KindIcon kind="sim" />
      <span className="inp"><input name="name" aria-label="로봇 이름" maxLength={128} value={name} autoFocus onChange={(e) => setName(e.target.value)} /></span>
      <button type="submit" className="btnp sb" disabled={busy}>저장</button><button type="button" className="btns sb" onClick={close}>닫기</button></form>
    {msg ? <Note msg={msg} /> : <p className="mu2 u9-note">{SIM_MANAGED}</p>}
  </section>;
}

// ── PC 설정 u9 판의 로봇 · 안전 · 기록과 클립(W54 · 팀장 11:32 「새 앱에 맞춰 다시」). 옛 lv-card 폼 대신 u9 판 부품(.pane · .ph · .rw · .inp · .sw · .btnp · .only).
// 값 · 저장 끝점(PATCH /org/settings · PATCH /robots/{id}) · 확인 단계 · 총괄만 규칙은 위 useOrgForm · Robots · VoiceOutput 그대로 ──
const ROBOT_PER = 3;
/** 글 마디 하나로 따로 둬 영어 사전(lang.en.ts)이 맞게 */
const CAP_TAG = '시뮬 모드·연결 상한 안에서만';
type Form = ReturnType<typeof useOrgForm>;
/** 조직 값 칸 하나의 입력(숫자 · 켜고 끄기 · 미끄럼 막대). 카드(OrgCardU9)와 안전 속도 한도 표(SpeedTable)가 같이 쓴다 */
function control(f: Field, form: Form, admin: boolean) {
  const v = form.shown(f), er = form.errs[f.key], d = form.desc(f);
  if (f.kind === 'switch') return <span className="u9-swbox"><input type="checkbox" role="switch" name={f.key} checked={v === true} disabled={!admin}
    aria-describedby={[`st-h-${f.key}`, d].filter(Boolean).join(' ')} onChange={(e) => form.edit(f, e.target.checked)} /><span className={`sw${v === true ? ' on' : ''}${admin ? '' : ' lock'}`} aria-hidden="true" /></span>;
  // 값이 없는 막대: 0.00 이나 가짜 막대 대신 회색 「없음」 하나
  if (f.kind === 'range') return simOut(v, '') === NO_VALUE ? <span className="mu2 u9-none" data-none>{NO_VALUE}</span>
    : <span className="u9-rng"><input type="range" name={f.key} min={f.min} max={f.max} step={f.step} value={String(v)} disabled={!admin} aria-describedby={d} onChange={(e) => form.edit(f, e.target.value)} />
    <output>{simOut(v, f.unit)}</output></span>;
  // 값이 없는 숫자 칸: 총괄은 그대로 넣을 수 있게 칸은 두고 빈 칸에 회색 「없음」
  return <span className={`inp u9-num${er ? ' bad' : ''}`}><input name={f.key} type="number" inputMode="decimal" min={f.min} max={f.max} step={f.step} readOnly={!admin} aria-describedby={d}
    aria-invalid={er ? true : undefined} aria-label={f.label} value={String(v)} placeholder={NO_VALUE} onChange={(e) => form.edit(f, e.target.value)} />{f.unit && v !== '' && <span className="u9-unit">{f.unit}</span>}</span>;
}
/** 조직 값 카드 u9 꼴. frame 이 있으면 .pane(자리 · 폭), 없으면 .pane 안 작은 묶음(머리 줄 + 줄). extra = 칸 아래 보기만 하는 줄 */
function OrgCardU9(p: CardProps & { frame?: CSSProperties; phone: boolean; extra?: ReactNode }) {
  const { admin, model, label, note, bad, cap, fields, frame, phone, extra } = p;
  const form = useOrgForm(p), { saved, msg, check, setCheck, warned, own, back, pre, why, save, tail, tagText, busy } = form;
  // 줄: 이름 · 범위와 기본(작게) · 모델 표 / 오른쪽 칸. 모델 칸에서 덮어쓴 값은 «공통으로 되돌리기» 를 칸 앞에
  const row = (f: Field) => <div key={f.key} className="rw u9-f" data-f={f.key}>
    <label className="u9-lab">
      <div className="u9-txt"><span className="u9-name">{f.label}{model && <span id={`st-o-${pre}${f.key}`} className={`rp u9-tag${own(f) ? ' lead' : ''}`}>{tagText(f)}</span>}</span>
        {f.kind === 'switch' ? <small id={`st-h-${f.key}`}>{f.hint}</small>
          : <small>{range(f)}{f.hint && <> · {f.hint}</>}</small>}{tail(f)}</div>
      <span className="r">{control(f, form, admin)}</span></label>
    {model && admin && own(f) && <button type="button" className="btns sb" onClick={() => back(f)}>공통으로 되돌리기</button>}
  </div>;
  const head = <div className="ph"><span className="ttl">{label}</span>{bad && <span className="rp u9-bad">{bad}</span>}{!phone && <span className="only">총괄만</span>}{cap && <span className="rp u9-tag">{CAP_TAG}</span>}
    <span className="u9-act">{saved && check !== null && <button type="button" className="btns sb" onClick={() => setCheck(null)}>취소</button>}
      {saved && <button type="submit" className="btnp sb" disabled={!admin || busy} aria-describedby={why}>{check !== null ? '이대로 저장' : '저장'}</button>}</span></div>;
  const lead = note && <p className="mu2 u9-note">{note}</p>;
  return <section className={frame ? 'pane u9-org' : 'u9-sub'} style={frame} aria-label={label} data-u9-org={p.id}>
    {saved ? <form onSubmit={save} noValidate>{head}{lead}
      {check !== null && <p className="why u9-check" role="status" data-save-check>바뀌는 값: {check}</p>}
      {check !== null && warned && <p className="why u9-warn" role="alert" data-save-warn>{warned}</p>}
      {fields.map(row)}</form> : <>{head}{lead}</>}
    {extra}
    <Note msg={msg} />
  </section>;
}

/** 안전 > 속도 한도(B5 · 팀장 16:38): 실기 · 시뮬 두 열 한 표. 실기 값은 지금 → 새 값 확인 뒤 저장(confirm). 로봇 한 대 값은 로봇 탭 · 로봇 설정 */
function SpeedTable(p: Omit<CardProps, 'fields' | 'label' | 'id'> & { frame: CSSProperties }) {
  const fields = [...REAL, ...SIM_CAP_NUM], sw = REAL[4];
  const form = useOrgForm({ ...p, id: 'speed', label: '속도 한도', confirm: true, fields }), { saved, msg, check, setCheck, warned, why, save, tail, busy } = form;
  const cell = (f: Field | string) => typeof f !== 'string' ? <>{control(f, form, p.admin)}{tail(f)}</> : <span className="na" data-none>{f}</span>;
  return <section className="pane u9-org" style={p.frame} aria-label="속도 한도" data-u9-org="speed">
    <form onSubmit={save} noValidate>
      <div className="ph"><span className="ttl">속도 한도</span><span className="only">총괄만</span>
        <span className="u9-act">{saved && check !== null && <button type="button" className="btns sb" onClick={() => setCheck(null)}>취소</button>}
          {saved && <button type="submit" className="btnp sb" disabled={!p.admin || busy} aria-describedby={why}>{check !== null ? '이대로 저장' : '저장'}</button>}</span></div>
      <p className="mu2 u9-note">로봇 모드 상한 안에서만 · 0 이면 그 방향 끔 · 로봇마다 더 낮게는 로봇 탭 · 로봇 설정</p>
      {check !== null && <p className="why u9-check" role="status" data-save-check>바뀌는 값: {check}</p>}
      {check !== null && warned && <p className="why u9-warn" role="alert" data-save-warn>{warned}</p>}
      {saved && <table className="b5-tbl" data-u9-speed>
        <thead><tr><th></th><th>실기<span className="rp u9-bad">실기 시험 전</span></th><th>시뮬</th></tr></thead>
        <tbody>{SPEED_ROWS.map(([name, small, real, sim]) => <tr key={name} data-row={name}><td>{name}<small>{small}</small></td><td className="c">{cell(real)}</td><td className="c">{cell(sim)}</td></tr>)}</tbody>
      </table>}
      {saved && <div className="rw u9-f" data-f={sw.key}><label className="u9-lab"><div className="u9-txt"><span className="u9-name">{sw.label} (실기)</span>
        <small id={`st-h-${sw.key}`}>{sw.hint}</small>{tail(sw)}</div><span className="r">{control(sw, form, p.admin)}</span></label></div>}
    </form>
    <Note msg={msg} />
  </section>;
}

/** 로봇 > 시뮬 > 기본 보행 정책(B5 · OrgSettings.sim_default_gait). 순서는 조종 Shift 1~4 와 같다(gait.tsx GAITS). 시뮬 로봇에 기본 걷기가 없고 임무가 걷기를 비우면 이 값 */
const GAIT_SMALL: Record<GaitName, string> = { classic: '순정 · 기본 걸음', sport: '순정 · 빠른 걸음', start: '학습 정책', ame2: '학습 정책 · 지형' };
function PolicyPick({ org, admin, cancel }: { org: Org; admin: boolean } & Cancel) {
  const cur = org.saved?.sim_default_gait, [pick, setPick] = useState<GaitName | null>(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState<Msg>(null);
  const shown = pick ?? cur ?? 'start';   // 서버 값 없음(옛 서버 · null) = 기본 START 로 보임(팀장 14:52 · 조정 17:43 · 로봇 설정 걷기 칸과 같은 규칙)
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!admin || busy || !org.saved) return;
    if (!pick || pick === cur) return setMsg({ text: '바뀐 값이 없습니다.', ok: true });
    setBusy(true); setMsg(null);
    try { org.put(await api.saveSettings({ sim_default_gait: pick }, cancel)); setPick(null); setMsg({ text: '저장했습니다. 다음 임무부터 적용됩니다.', ok: true }); }
    catch (err) { setMsg({ text: (err as ApiFail).message }); }
    finally { setBusy(false); }
  };
  return <section className="u9-sub" aria-label="기본 보행 정책" data-u9-org="policy">
    <form onSubmit={save} noValidate>
      <div className="ph"><span className="ttl">기본 보행 정책</span><span className="only">총괄만</span>
        <span className="u9-act">{org.saved && <button type="submit" className="btnp sb" disabled={!admin || busy} aria-describedby={admin ? undefined : ORG_WHY}>저장</button>}</span></div>
      {org.saved && <div className="b5-pol" role="radiogroup" aria-label="기본 보행 정책">{GAITS.map(({ g, name, n }) =>
        <button key={g} type="button" role="radio" aria-checked={shown === g} className={shown === g ? 'on' : ''} disabled={!admin}
          onClick={() => { setPick(g); setMsg(null); }} data-gait={g}><b translate="no">{name}<kbd>Shift {n}</kbd></b><small>{GAIT_SMALL[g]}</small></button>)}</div>}
      <p className="mu2 u9-note" style={{ margin: '10px 0 18px' }}>새 시뮬 로봇과 걷기를 비워 둔 임무가 이 정책으로 걷습니다. 로봇마다 다르게 하려면 로봇 탭 · 로봇 설정</p>
    </form>
    <Note msg={msg} />
  </section>;
}

/** 「기본값으로 되돌리기」(B5 · 팀장 16:38): 이 쪽 값들을 셋업 기본값(계약 OrgSettings 기본값)으로. 되돌리기 전에 바뀌는 값을 보이고 한 번 묻는다.
 *  예전 정책별 탭에서 덮어쓴 값(model_overrides)도 이 쪽 칸이면 지운다(정책별 탭을 뺐으니 보이지 않는 값이 남지 않게) */
const DEFAULT = (k: keyof OrgSettings) => (orgSettingsSchema.properties as Record<string, { default?: unknown }>)[k]?.default;
const RESET_LABEL: Partial<Record<keyof OrgSettings, string>> = { voice_reply_output: '대답 소리 출력', sim_default_gait: '기본 보행 정책' };
/** button = 머리 줄(.hd) 끝 단추, modal = 쪽 맨 끝에 그릴 확인 창(.hd 안에 두면 창이 머리 줄 높이에 잘림) */
function useResetDefaults({ org, admin, fields, extra = [], title, done, cancel }: { org: Org; admin: boolean; fields: Field[]; extra?: (keyof OrgSettings)[]; title: string; done: () => void } & Cancel): { button: ReactNode; modal: ReactNode } {
  const [ask, setAsk] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const saved = org.saved;
  if (!admin || !saved || !fields.length) return { button: null, modal: null };
  const keys = [...fields.map((f) => f.key), ...extra];
  // 걷기 정책은 값(start · ame2) 대신 화면 이름(START · AME-2)으로(FIX-LIST 5)
  const say = (k: keyof OrgSettings, v: unknown) => { const f = fields.find((x) => x.key === k); return typeof v === 'boolean' ? (v ? '켬' : '끔') : k === 'sim_default_gait' ? (GAITS.find((x) => x.g === v)?.name ?? `${v}`) : `${v}${f?.unit ? ` ${f.unit}` : ''}`; };
  const name = (k: keyof OrgSettings) => fields.find((x) => x.key === k)?.label ?? RESET_LABEL[k] ?? k;
  const changes = keys.filter((k) => DEFAULT(k) !== undefined && saved[k] !== undefined && saved[k] !== DEFAULT(k)).map((k) => `${name(k)} ${say(k, saved[k])} → ${say(k, DEFAULT(k))}`);
  const clear = Object.fromEntries(Object.entries(saved.model_overrides ?? {}).map(([m, f]) => [m, Object.fromEntries(Object.keys(f).filter((k) => keys.includes(k as keyof OrgSettings)).map((k) => [k, null]))])
    .filter(([, f]) => Object.keys(f).length));
  const close = () => { setAsk(false); setErr(''); };
  const go = async () => {
    if (busy) return;
    setBusy(true); setErr('');
    const patch: Record<string, unknown> = Object.fromEntries(keys.filter((k) => DEFAULT(k) !== undefined).map((k) => [k, DEFAULT(k)]));
    if (Object.keys(clear).length) patch.model_overrides = clear;
    try { org.put(await api.saveSettings(patch as OrgSettingsPatch, cancel)); setAsk(false); done(); }
    catch (e) { setErr((e as ApiFail).message); }
    finally { setBusy(false); }
  };
  return { button: <button type="button" className="btns sb u9-reset" onClick={() => setAsk(true)} data-u9-reset>기본값으로 되돌리기</button>,
    modal: ask && <><div className="scrim" onClick={close} />
      <div className="g modal" style={{ width: '560px' }} role="dialog" aria-modal="true" aria-label={`${title} 기본값으로 되돌리기`} onKeyDown={(e) => { if (e.key === 'Escape') close(); }} data-u9-reset-ask>
        <div className="row" style={{ justifyContent: 'space-between' }}><span className="ttl">{`${title} 값을 기본값으로 되돌릴까요?`}</span></div>
        <p style={{ fontSize: '14px', fontWeight: 600, marginTop: '18px', lineHeight: 1.7 }} data-u9-reset-list>{changes.length || Object.keys(clear).length
          ? <>바뀌는 값: {changes.join(' · ') || '정책별로 따로 둔 값 지움'}</> : '지금 값이 모두 기본값입니다.'}</p>
        {err && <p role="alert" className="why u9-orgerr" style={{ fontSize: '13px', fontWeight: 700, marginTop: '12px' }}>{err}</p>}
        <div style={{ display: 'flex', gap: '10px', marginTop: '22px' }}>
          <button type="button" className="mbtn sec" style={{ flex: 1 }} onClick={close} autoFocus>취소</button>
          <button type="button" className="btnp mbtn" style={{ flex: 1 }} disabled={busy} onClick={() => void go()} data-u9-reset-go>기본값으로 되돌리기</button></div>
      </div></> };
}

/** B5 기록과 클립 · 보관 칸 아래 두 줄과 서버 저장 공간(GET /org/clip-storage) */
const gb = (b: number) => (b / 1e9 >= 10 ? (b / 1e9).toFixed(0) : (b / 1e9).toFixed(1));
function ClipRows({ st }: { st: { v?: ClipStorage; err?: string } }) {
  const v = st.v, next = !v ? '' : v.retention_days == null ? '보관 기간을 저장하면 시작합니다' : `${v.next_sweep_at ? whenAt(v.next_sweep_at, true) : '10 분 안'} · 클립 ${v.due.toLocaleString()} 개`;
  return <>
    <div className="rw"><div>사건 기록</div><span className="r mu2" style={{ marginLeft: 'auto', fontSize: '14px' }}>지우지 않음 · 시각 · 로봇 · 내용은 남음</span></div>
    {(v || st.err) && <div className="rw" data-u9-clip-next><div>다음 지우기</div><span className="r mu2" style={{ marginLeft: 'auto', fontSize: '14px' }}>{st.err ?? next}</span></div>}
  </>;
}
function ClipSpace({ st }: { st: { v?: ClipStorage; err?: string } }) {
  const v = st.v, total = v && v.free_bytes != null ? v.bytes + v.free_bytes : 0;
  if (!v && !st.err) return null;   // 받는 중 · 이 몫이 없는 서버(길 없음 · 다른 꼴) = 칸 숨김
  return <section className="pane u9-org" style={{ width: 464 }} aria-label="서버 저장 공간" data-u9-clip-space>
    <div className="ph"><span className="ttl">서버 저장 공간</span></div>
    {st.err ? <Why alert>{st.err}</Why> : v && <>
      <div className="b5-big" data-u9-clip-bytes>{gb(v.bytes)}<small>GB · 클립 {v.clips.toLocaleString()} 개</small></div>
      <div className="b5-meter"><i style={{ width: `${total && v.bytes ? Math.max(1, Math.round(v.bytes / total * 100)) : 0}%` }} /></div>
      <div className="mu2" style={{ fontSize: '13px', fontWeight: 600 }}>{[v.free_bytes != null && `남은 공간 ${gb(v.free_bytes)} GB`, v.oldest_at && `가장 오래된 클립 ${md(v.oldest_at)}`].filter(Boolean).join(' · ')}</div></>}
  </section>;
}

export type OrgPageId = 'robot' | 'safety' | 'clip';
const ORG_WHY = 'u9-org-why';
type OrgPageProps = { page: OrgPageId; user: User; refresh: () => void } & Cancel;
export function OrgPage(props: OrgPageProps) {
  const org = useOrg(props.cancel);
  return <OrgPanels {...props} org={org} />;
}

/** PC 와 폰의 로봇 · 안전 · 기록과 클립 카드. 폰의 시뮬 값은 조작에서 고친다.
 *  B5 12/02(팀장 16:38): 로봇 = 정책별 탭 뺌 · 시뮬 기본 보행 정책 · 시뮬 속도 상한은 안전으로. 안전 = 실기 · 시뮬 속도 한도 한 표. 두 쪽에 「기본값으로 되돌리기」.
 *  기록과 클립 = 보관 칸 + 서버 저장 공간(「기록으로 가기」 칸 뺌) */
function OrgPanels({ page, user, refresh, cancel, org, phoneWhy }: OrgPageProps & { org: Org; phoneWhy?: string }) {
  const admin = user.role === 'ORG_ADMIN', phone = phoneWhy != null;
  const [gen, setGen] = useState(0), bump = () => setGen((n) => n + 1);
  const card = (p: Omit<CardProps, 'org' | 'admin' | 'cancel'>, frame?: CSSProperties, extra?: ReactNode) => <OrgCardU9 key={`${p.id}-${gen}`} org={org} admin={admin} cancel={cancel} frame={frame} phone={phone} whyId={phoneWhy ?? ORG_WHY} extra={extra} {...p} />;
  // 옛 서버(끝점 없음 · 다른 꼴)면 값 없이 비움: 숫자 칸이 아니면 받지 않은 것으로
  const storage = useLoad(() => page === 'clip' && !phone ? orAbsent(api.clipStorage(cancel)).then((v) => (typeof v?.clips === 'number' && typeof v.bytes === 'number' && typeof v.due === 'number' ? v : undefined))
    : Promise.resolve(undefined), [page, phone, org.saved?.clip_retention_days]);
  // 총괄만 까닭은 머리 줄에 한 번(W179 · 같은 말 두 번 없음): 칸마다 회색 저장 단추 · 칸이 이 한 줄을 가리킨다
  const reset = useResetDefaults({ org, admin: admin && !phone, cancel, done: bump, ...(page === 'robot'
    ? { title: '로봇', fields: [...LEASE, ...COMMON, ...SIM_INPUT, ...SIM_VIEW], extra: ['voice_reply_output', 'sim_default_gait'] as (keyof OrgSettings)[] }
    : page === 'safety' ? { title: '안전', fields: [...REAL, ...SIM_CAP] } : { title: '', fields: [] }) });
  const err = !phone && <>{org.err && <span className="why u9-orgerr" role="alert">{org.err}</span>}{!admin && <span id={ORG_WHY} className="mu2 u9-orgwhy" data-why>{ONLY_ADMIN}</span>}</>;
  if (page === 'robot') return <>
    <div className="hd"><span className="ttl">로봇</span>{err}{reset.button}</div>
    <div className="u9-col" style={{ left: 368, top: 160, width: 744, height: grow(896) }}>
      <div className="pane u9-org" aria-label="시뮬 로봇 · 대답 소리">
        {admin && <Robots refresh={refresh} cancel={cancel} />}
        <VoiceOutput key={`voice-${gen}`} org={org} admin={admin} cancel={cancel} />
      </div>
      <div className="pane u9-org u9-fill" aria-label="조종권과 기준값">
        {card({ id: 'lease', label: '조종권·연결', fields: LEASE })}
        {card({ id: 'org', label: '조직 기준값', fields: COMMON })}
      </div>
    </div>
    {!phone && <div className="pane u9-org u9-sim" style={{ left: 1136, top: 160, width: 760, height: grow(896) }} aria-label="시뮬">
      <div className="ph"><span className="ttl">시뮬</span></div>
      <div className="st-scope">
        <PolicyPick key={`policy-${gen}`} org={org} admin={admin} cancel={cancel} />
        {card({ id: 'siminput', label: '조종 입력 · 시뮬 임무', fields: SIM_INPUT })}
        {card({ id: 'simview', label: '표시', fields: SIM_VIEW })}
      </div>
    </div>}
    {reset.modal}
  </>;
  if (page === 'safety') return <>
    <div className="hd"><span className="ttl">안전</span>{err}{reset.button}</div>
    <div className="u9-pair" style={{ left: 368, top: 160, width: 1528 }}>
      {phone ? card({ id: 'speed', label: '속도 제한', bad: '실기 시험 전', confirm: true, note: SPEED_NOTE, fields: REAL }, { width: 1040, alignSelf: 'flex-start' })
        : <SpeedTable key={`speed-${gen}`} org={org} admin={admin} cancel={cancel} whyId={ORG_WHY} frame={{ width: 1040, alignSelf: 'flex-start' }} />}{/* 칸 높이 = 내용만큼(옆 고정 안전값 높이로 늘리지 않음 · 아래 빈 띠 없음 · mai 02:16 · W127) */}
      <section className="pane u9-org u9-fixed" style={{ width: 464, alignSelf: 'flex-start' }} aria-label="고정 안전값">
        <div className="ph"><span className="ttl">고정 안전값</span><span className="u9-act"><span className="rp u9-lock" data-u9-viewonly>{LOCK}보기만</span></span></div>
        {FIXED.map(([k, v]) => <div key={k} className="rw"><div>{k}</div><span className="r">{v}</span></div>)}
        <div className="u9-sub" data-u9-real-table><h5>PC 조종 고정 값</h5>
          {SERVER_CMD.map(([k, v]) => <div key={k} className="rw"><div>{k}</div><span className="r">{v}</span></div>)}</div>
      </section>
    </div>
    {reset.modal}
  </>;
  const clipFrame = { width: 1040 };
  return <>
    <div className="hd"><span className="ttl">기록과 클립</span>{err}</div>
    <div className="u9-pair" style={{ left: 368, top: 160, width: 1528, alignItems: 'start' }}>
      {org.saved?.clip_retention_days != null
        ? card({ id: 'clip', label: '클립 보관', fields: CLIP, confirm: true, always: true, warn: (p) => clipWarn(p.clip_retention_days) }, clipFrame, !phone && <ClipRows st={storage} />)
        : !phone && org.saved && <section className="pane u9-org" style={clipFrame} aria-label="클립 보관">
          <div className="ph"><span className="ttl">클립 보관</span></div>
          <div className="rw" data-later><div>{CLIP[0].label}</div><span className="r mu2" data-none>{NO_VALUE}</span></div></section>}
      {phone ? <section className="pane u9-org" style={{ width: 464 }} aria-label="기록에서 클립 보기">{/* 폰은 그대로(B5 는 PC 설정 결정) */}
        <div className="ph"><span className="ttl">기록에서 클립 보기</span></div>
        <div className="rw"><a className="btns sb u9-link" href="#/history">기록으로 가기</a></div>
      </section> : <ClipSpace st={storage} />}
    </div>
  </>;
}
