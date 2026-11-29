import { en, type Lang } from '../../lang';

const names = new Map([
  ['큰 공장', 'Large Factory'],
  ['지하 공동구', 'Utility Tunnel'],
  ['해외 플랜트', 'Overseas Plant'],
  ['장애물 경기장', 'Obstacle Arena'],
  ['조선대 IT융합대학', 'Chosun University College of IT Convergence'],
  ['인공지능사관학교', 'AI Academy'],
  ['1층 · 마당과 배관', 'Floor 1 · Yard and Piping'],
  ['2층 · 공정동 안', 'Floor 2 · Process Building Interior'],
  ['지붕 배관층', 'Roof Piping Level'],
  ['지붕', 'Roof'],
  ['구간 A', 'Section A'],
  ['구간 B', 'Section B'],
  ['1층 공정 구역', 'Floor 1 · Process Area'],
  ['배관 층', 'Piping Level'],
  ['경기장 전체', 'Entire Arena'],
  ['경기장', 'Arena'],
]);

export function mapName(name: string, lang: Lang) {
  if (lang !== 'en') return name;
  const basement = /^지하\s*(\d+)\s*층$/.exec(name);
  const floor = /^(\d+)\s*층$/.exec(name);
  if (basement) return `Basement ${basement[1]}`;
  if (floor) return `Floor ${floor[1]}`;
  return names.get(name) ?? name;
}

export function placeLabel(place: { site: { name: string }; building: { name: string }; floor: { name: string } }, lang: Lang, separator = ' · ') {
  const { site, building, floor } = place;
  return [...new Set([site.name, building.name]), floor.name].map((name) => mapName(name, lang)).join(separator);
}

export const mapText = (text: string, lang: Lang) => lang === 'en' ? en(text) ?? text : text;
