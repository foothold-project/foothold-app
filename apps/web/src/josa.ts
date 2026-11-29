// 이름 뒤 조사(받침 판정). 가져오는 것 없음: rt.ts 가 써도 rt ↔ fake 순환이 생기지 않게 따로 둔다.
/** 이름 뒤 은/는: 끝 글자가 한글이면 받침, 숫자 · 영문이면 읽는 소리의 받침(1 일 · 3 삼 · 6 육 · 7 칠 · 8 팔 · 0 영 · L 엘 · M 엠 · N 엔 · R 알 = 은) */
const hasFinal = (name: string) => {
  const ch = name.trim().slice(-1), c = ch.charCodeAt(0) - 0xac00;
  if (c >= 0 && c <= 11171) return c % 28 !== 0;
  return /[013678lmnr]/i.test(ch);
};
export const eunNeun = (name: string) => (hasFinal(name) ? '은' : '는');
/** 이름 뒤 이/가(같은 받침 규칙 · F13: 「김도윤이」 · 「이서아가」 · 「운영자 A가」) */
export const iGa = (name: string) => (hasFinal(name) ? '이' : '가');
/** 이름 뒤 을/를(같은 받침 규칙 · 붙여 씀: 「K-06을」 · 「K-02를」) */
export const eulReul = (name: string) => (hasFinal(name) ? '을' : '를');
