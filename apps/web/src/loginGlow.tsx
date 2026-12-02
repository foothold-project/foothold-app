import { useEffect, useRef } from 'react';
import type { ArtTone } from './emptyart';

const arrival = 2160;
const period = 6200;
// 닿는 순간부터 두 번 숨쉬고, 마지막 1.15초 동안 바탕색으로 돌아온다.
const breath = [[0, .12], [800, 1], [1650, .08], [2450, .9], [3600, 0]];

// 그림에 있는 점의 중심. 좌표는 그림을 640 × 360에 맞췄을 때의 값.
const factory = [
  [170,141],[173.4,142.6],[175.3,144.8],[177.1,150.8],[177.3,158.3],[177.2,162.6],
  [177.1,166.8],[177.9,171.5],[181,175.1],[186.6,176.3],[209.5,176.4],[215.6,176.3],
  ...[219.6,224.2,228.4,232.6,237.2,241.4,245.6,250.3,254.5,258.6,263,267.4,272.2,276.3,
    280.8,285.2,289.4,293.7,298,302.2,306.3,310.6,314.6,319,323,327.1,331.8,334.9,338.6,
    342.8,347.6,351.8,355.8,360.6,364.8,369,373,377.3,381.4,385.8,390,394.5].map(x => [x,176.2])
];
const terrain = [
  [97.4,311],[103.4,304.2],[109.5,297.5],[117.1,291.3],[124.8,285.9],[131.5,280.8],
  [135.4,274.2],[134.6,267.8],[130.9,261.4],[125,255.9],[117.5,251.8],[108.9,248.9],
  [99.6,246.9],[91,244.8],[82.1,242.8],[73.4,239.8],[65.9,234.1],[64.9,226.2],[69.1,217.6],
  [73.3,208.8],[79.6,203],[89.9,191.7],[97.2,187.8],[102,183.8],[104.9,179.5],[111.3,177.8],
  [125.8,164.6],[131.8,160],[140.2,155],[148.6,151.2],[156.9,148.4],[165.6,146.4],
  [173.9,145.6],[182.6,145.8],[191.3,146.2],[199.8,146.7],[208.1,147.6],[217,148.4],
  [225.6,148.6],[234.2,148.3],[243.1,147.4],[251,145.6],[259.2,142.9],[267,139.9],
  [274.4,136.3],[281.3,132.6],[288,128.2],[294.2,124],[304.6,115.3],[316,105.5],
  [320.9,100.5],[326.2,95.4],[331.4,91],[340.8,85.2],[348,82],[355,80],[362,78.9],
  [368,79],[374,80.3],[379.3,82.4],[385.5,86.7],[389.8,91.4],[394,96]
];
const factoryPhone = [
  [225.7,294.2],[225.7,277.4],[225.6,261.5],[225.5,244.1],[225.5,228.1],[225.3,211.2],
  [225.3,192.5],[225.4,174.3],[225.7,153.9],[226,137.4],[232.9,122.9],[244.9,116.2],
  [260.2,114.9],[275.1,114.4],[291,114.4]
];
const terrainPhone = [
  [187.1,351],[219,302.1],[215.8,251.5],[225.2,233.3],[249.9,218.8],[278.6,209.2],
  [308.3,204.2],[333.4,195.4],[351.2,176.4],[370.3,152],[390,126.2],[408,103.3],[427,85]
];

function pulseAt(t: number) {
  const sinceArrival = t - arrival;
  if (sinceArrival < 0 || sinceArrival >= breath[breath.length - 1][0]) return 0;
  const i = breath.findIndex(([ms]) => ms > sinceArrival);
  const [start, from] = breath[i - 1];
  const [end, to] = breath[i];
  const eased = (1 - Math.cos(Math.PI * (sinceArrival - start) / (end - start))) / 2;
  return from + (to - from) * eased;
}

function dotOpacity(t: number, peak: number, rise: number, fade: number, contact: boolean) {
  if (contact) {
    if (t < arrival) return 0;
    if (t < peak) return .35 + .65 * (t - arrival) / rise;
  } else if (t < peak) {
    return Math.max(0, 1 - (peak - t) / rise);
  }
  return Math.max(0, 1 - (t - peak) / fade);
}

function svg<K extends keyof SVGElementTagNameMap>(parent: SVGElement, name: K, attrs: Record<string, number | string>) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent.append(node);
  return node;
}

function routeToCard(route: SVGSVGElement, card: HTMLElement, phone: boolean, light: boolean) {
  const {width, height, left, top} = route.getBoundingClientRect();
  if (!width || !height || width <= height) return [];
  route.setAttribute('viewBox', `0 0 ${width} ${height}`);

  const box = card.getBoundingClientRect();
  const scale = card.offsetWidth ? box.width / card.offsetWidth : 1;
  const radius = Math.max(0, ((parseFloat(getComputedStyle(card).borderTopLeftRadius) || 0) - .5) * scale);
  const edge = box.left - left + .5 * scale;
  const ceiling = box.top - top + .5 * scale;
  const floor = box.bottom - top - .5 * scale;
  const imageWidth = phone ? 1290 : 1600;
  const imageHeight = phone ? 700 : 900;
  const cover = Math.max(width / imageWidth, height / imageHeight);
  const drawWidth = imageWidth * cover;
  const drawHeight = imageHeight * cover;
  const artPoints = phone ? (light ? terrainPhone : factoryPhone) : (light ? terrain : factory);
  const points = artPoints.map(([x, y]) => [
    (width - drawWidth) / 2 + x / 640 * drawWidth,
    (height - drawHeight) / 2 + y / 360 * drawHeight,
  ]);
  const crossing = points.findIndex(([x]) => x >= edge);
  const before = crossing > 0 ? points[crossing - 1] : points[points.length - 1];
  const after = crossing > 0 ? points[crossing] : before;
  const entry = crossing > 0
    ? before[1] + (after[1] - before[1]) * (edge - before[0]) / (after[0] - before[0])
    : before[1];
  const y = Math.max(ceiling + radius, Math.min(floor - radius, entry));
  const visible = (crossing > 0 ? points.slice(0, crossing) : points)
    .filter(([x, dy]) => x > 3 && x < edge - 3 && dy > 3 && dy < height - 3);
  if (!visible.length) return [];

  // 그림의 점 경로와 카드 사이의 간격만 같은 방향으로 채운다.
  const [lastX, lastY] = visible[visible.length - 1];
  const span = Math.hypot(edge - lastX, y - lastY);
  const step = phone ? 17 : 13;
  const pieces = span > step * 1.5 ? Math.round(span / step) : 1;
  for (let i = 1; i < pieces; i++) {
    const t = i / pieces;
    const x = lastX + (edge - lastX) * t;
    const nextY = lastY + (y - lastY) * t;
    visible.push([x, nextY]);
    svg(route, 'circle', { cx: x, cy: nextY, r: phone ? 1.05 : .9, class: 'trail' });
  }
  visible.push([edge, y]);

  const hop = (arrival - 20 - 140) / (visible.length - 1);
  return visible.map(([x, cy], i) => {
    const dot = svg(route, 'g', { opacity: 0 });
    const contact = i === visible.length - 1;
    if (contact) dot.setAttribute('data-login-contact', '');
    const r = phone ? 3.2 : 3.6;
    if (light) svg(dot, 'circle', { cx: x, cy, r, class: 'footstep' });
    else {
      svg(dot, 'circle', { cx: x, cy, r, class: 'route-glow' });
      svg(dot, 'circle', { cx: x, cy, r: phone ? 2.1 : 2.25, class: 'route-core' });
    }
    if (contact) return { dot, contact, peak: arrival + 35, rise: 35, fade: light ? 90 : 120 };
    // 밝음: 발자국이 하나씩 찍히고 한동안 남아 카드 쪽으로 다가오는 자국이 보이게(12/03 장부 D1 · 전에는 0.07 초만 켜져 안 보였음).
    return { dot, contact, peak: 140 + hop * i, rise: light ? 28 : 55, fade: light ? 900 : 155 };
  });
}

export function LoginGlow({ place, tone }: { place: 'pc' | 'phone'; tone: ArtTone }) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const route = ref.current;
    const stage = route?.parentElement;
    const card = stage?.querySelector<HTMLElement>('[data-login-glow-card]');
    if (!route || !stage || !card) return;

    const phone = place === 'phone';
    const light = tone === 'light';
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const portrait = window.matchMedia?.('(orientation: portrait)');
    let frame = 0;
    let epoch: number | undefined;
    let dots: ReturnType<typeof routeToCard> = [];
    const setTint = (pulse: number) => card.style.setProperty('--login-pulse', String(pulse));

    function draw(now: number) {
      epoch ??= now;
      const t = (now - epoch) % period;
      for (const { dot, contact, peak, rise, fade } of dots) {
        const opacity = dotOpacity(t, peak, rise, fade, contact);
        if (Number(dot.getAttribute('opacity')) !== opacity) dot.setAttribute('opacity', String(opacity));
      }
      setTint(pulseAt(t));
      frame = requestAnimationFrame(draw);
    }

    const layout = () => {
      cancelAnimationFrame(frame);
      route.replaceChildren();
      setTint(0);
      if (portrait?.matches) return;
      dots = routeToCard(route, card, phone, light);
      if (!dots.length) return;
      if (reduced?.matches) {
        dots[dots.length - 1].dot.setAttribute('opacity', '.72');
        setTint(.3);
      } else {
        frame = requestAnimationFrame(draw);
      }
    };

    const observer = new ResizeObserver(layout);
    observer.observe(stage);
    observer.observe(card);
    window.addEventListener('resize', layout);
    reduced?.addEventListener?.('change', layout);
    layout();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', layout);
      reduced?.removeEventListener?.('change', layout);
      route.replaceChildren();
      card.style.removeProperty('--login-pulse');
    };
  }, [place, tone]);

  return <svg ref={ref} className="login-glow-route" aria-hidden="true" focusable="false" />;
}
