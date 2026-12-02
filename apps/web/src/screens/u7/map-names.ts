import { en, type Lang } from '../../lang';
import { EN_MAP } from '../../lang.en';

const names = new Map(Object.entries(EN_MAP));

export function mapName(name: string, lang: Lang) {
  if (lang !== 'en') return name;
  const basement = /^지하\s*(\d+)\s*층$/.exec(name);
  const floor = /^(\d+)\s*층$/.exec(name);
  if (basement) return `Basement ${basement[1]}`;
  if (floor) return `Floor ${floor[1]}`;
  return names.get(name) ?? name;
}

/** 현장 · 건물 · 층 이름을 잇는다. 앞 이름이 뒤 이름에 이미 들어 있으면 한 번만(「큰 공장」 · 「큰 공장」 · 「지붕」 → 「큰 공장 지붕」 · GATE 2e49e3d5) */
export function placeLabel(place: { site: { name: string }; building: { name: string }; floor: { name: string } }, lang: Lang, separator = ' · ') {
  const names = [place.site.name, place.building.name, place.floor.name];
  return names.filter((n, i) => i === names.length - 1 || !names.slice(i + 1).some((later) => later.includes(n))).map((name) => mapName(name, lang)).join(separator);
}

export const mapText = (text: string, lang: Lang) => lang === 'en' ? en(text) ?? text : text;
