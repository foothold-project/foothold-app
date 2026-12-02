/** 임무 이름 규칙(설계 2 · 3 차): 임무 탭 · 기록 탭 보고서가 함께 쓴다(무거운 임무 탭 화면을 기록 탭에 끌어오지 않게 따로 둠) */
/** 임무 이름 「F-A 교대 순찰 · 공정 C · D」 → 표지 F-A · 제목 교대 순찰 · 자리 공정 C · D (설계 2 · 3 차 이름 규칙). 표지가 없으면 이름 그대로 */
export function codeOf(name: string): { code: string | null; title: string; area: string } {
  const m = /^([A-Z]{1,2}-[A-Z0-9]{1,3})\s+(.+)$/.exec(name.trim());
  const rest = m ? m[2] : name.trim(), k = rest.indexOf(' · ');
  return { code: m ? m[1] : null, title: k > 0 ? rest.slice(0, k) : rest, area: k > 0 ? rest.slice(k + 3) : '' };
}
/** 자리 이름 앞부분: 「공정 F 가스 설비 둘레」 → 공정 F · 「서편 탱크 마당 2 · 구형 저장」 → 서편 탱크 마당 2 (첫 묶음에서 한 글자 표지까지, 없으면 두 낱말) */
export function placeOf(area: string) {
  const seg = area.split(' · ')[0].trim(), w = seg.split(/\s+/), i = w.findIndex((t, k) => k > 0 && /^[A-Z0-9]{1,2}$/.test(t));
  return i > 0 ? w.slice(0, i + 1).join(' ') : w.length > 2 ? w.slice(0, 2).join(' ') : seg;
}
/** 같은 지도에 제목이 같은 임무(가스 측정 F-E · F-F · F-H)는 제목에 자리를 붙여 구별(등록 이름 「F-E 가스 측정 · 공정 F 가스 설비 둘레」 의 자리).
 *  short = 오늘 일정 막대처럼 좁은 칸(25 분 막대 ≈ 글 네 자): 표지 + 제목 첫 낱말(「F-E 가스」). 겹치지 않으면 제목 그대로 */
export function nameIn(name: string, all: string[]) {
  const c = codeOf(name), dup = !!c.area && all.some((n) => n !== name && codeOf(n).title === c.title), place = dup ? placeOf(c.area) : '';
  return { ...c, title: place ? `${c.title} · ${place}` : c.title, short: place ? `${c.code ? `${c.code} ` : ''}${c.title.split(' ')[0]}` : c.title };
}
