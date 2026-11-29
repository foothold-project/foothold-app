// 탭을 옮겨도 남겨 두는 편집 상태(11-29 가볍게): App 이 지도 편집(mapedit) · 임무 탭(missiontab) 화면을 받지 않고도 읽고 쓰게 여기에. 값 그대로, 두 화면이 다시 내보낸다
import type { Draft, Job } from './mapedit';

export const kept: { d: Draft | null; job: Job | null } = { d: null, job: null };
/** rehearse = 지도 탭 「이 지도로 모의 실행」 이 넘긴 층과 그때 보던 판(D16 · 승인 판이 아니어도 그 판 그대로). 한 번 쓰고 비움 */
export type Rehearse = { floor: string; version: string | null };
export const keptMission: { sel: string; rehearse: Rehearse | null } = { sel: '', rehearse: null };
