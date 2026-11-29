// W4 ③ 보관한 로봇 · 되살리기: GET /robots/archived · POST restore · 409 쉬운 문구 · 실기는 다시 붙이라는 안내
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFail, api, type ArchivedRobot } from '../api';
import { RobotArchive } from '../screens/robotarchive';
import trashSrc from '../screens/trash.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const draw = async (refresh = () => {}) => { box = document.createElement('div'); document.body.append(box); act(() => { root = createRoot(box); root.render(<RobotArchive refresh={refresh} />); }); await flush(); };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const R = (id: string, p: Partial<ArchivedRobot> = {}): ArchivedRobot => ({ id, name: `Go2-${id}`, model: 'unitree_go2', simulation: false, demo: false, robot_serial: 'B42', owner: { id: 'o1', display_name: '이운영' }, archived_at: '2026-11-29T01:00:00Z', ...p });
const btn = (id: string) => box.querySelector<HTMLButtonElement>(`[data-archived="${id}"] button`)!;

describe('보관한 로봇(W4 ③)', () => {
  it('목록 · 종류 · 담당 · 되살리면 다시 받고 로봇 목록 갱신, 실기는 연결 코드 안내', async () => {
    let left = [R('a'), R('s', { simulation: true, robot_serial: null, owner: null })];
    vi.spyOn(api, 'archivedRobots').mockImplementation(() => Promise.resolve({ items: left }));
    const rest = vi.spyOn(api, 'restoreRobot').mockImplementation((id) => { left = left.filter((x) => x.id !== id); return Promise.resolve({} as never); });
    const refresh = vi.fn();
    await draw(refresh);
    expect([...box.querySelectorAll('[data-archived]')].map((x) => x.querySelector('.lbl')!.textContent + ' ' + x.querySelector('b')!.textContent)).toEqual(['실기 Go2-a', '시뮬 Go2-s']);
    expect(box.querySelector('[data-archived="s"]')!.textContent).toContain('담당 없음');
    act(() => btn('a').click()); await flush();
    expect(rest).toHaveBeenCalledWith('a', undefined);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(box.querySelector('[role="status"]')!.textContent).toBe('«Go2-a» 로봇을 되살렸습니다. 연결 코드로 다시 붙여야 명령을 보낼 수 있습니다.');
    expect(box.querySelectorAll('[data-archived]').length).toBe(1);
  });
  it('409 이름 · 기체번호 겹침은 쉬운 문구, 목록 갱신 안 함', async () => {
    vi.spyOn(api, 'archivedRobots').mockResolvedValue({ items: [R('a'), R('b')] });
    vi.spyOn(api, 'restoreRobot').mockRejectedValueOnce(new ApiFail(409, 'ROBOT_NAME_TAKEN', 'x')).mockRejectedValueOnce(new ApiFail(409, 'ROBOT_SERIAL_TAKEN', 'x'));
    const refresh = vi.fn();
    await draw(refresh);
    act(() => btn('a').click()); await flush();
    expect(box.querySelector('[role="alert"]')!.textContent).toBe('되살리지 못했습니다. 같은 이름의 로봇이 이미 있습니다. 그 로봇 이름을 바꾼 뒤 다시 되살리세요.');
    act(() => btn('b').click()); await flush();
    expect(box.querySelector('[role="alert"]')!.textContent).toContain('같은 기체번호의 로봇이 이미 등록돼 있습니다');
    expect(refresh).not.toHaveBeenCalled();
  });
  it('비면 「보관한 로봇이 없습니다」, 옛 서버 404 는 기능 없음 문구 · 휴지통 화면 아래에 붙음', async () => {
    vi.spyOn(api, 'archivedRobots').mockResolvedValueOnce({ items: [] });
    await draw();
    expect(box.querySelector('[data-empty]')!.textContent).toBe('보관한 로봇이 없습니다.');
    act(() => root?.unmount()); box.remove();
    vi.spyOn(api, 'archivedRobots').mockRejectedValueOnce(new ApiFail(404, 'NOT_FOUND', 'x'));
    await draw();
    expect(box.querySelector('[role="alert"]')!.textContent).toContain('서버에 보관함 기능이 아직 없습니다.');
    expect(trashSrc).toMatch(/<RobotArchive cancel=\{c\.cancel\} refresh=\{c\.refresh\} \/>/);
  });
});
