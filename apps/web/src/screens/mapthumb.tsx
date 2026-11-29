import { useEffect, useId, useRef, useState } from 'react';
import type { MapVersion } from '../../../contracts/ts';
import { api } from '../api';
import { FactoryImage } from '../mapframe';
import { toPixel, useFit } from './mapbase';
import './mapthumb.css';

/** Pick the wall polarity for older occupancy rasters that use a dark background. */
export function inkOf(pixels: Uint8ClampedArray) {
  let sum = 0, n = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    sum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    n++;
  }
  return n && sum / n < 128 ? 'dark' : 'light';
}

function Occupancy({ v, error }: { v: MapVersion; error: () => void }) {
  const id = `thumb-raster-${useId().replace(/:/g, '')}`;
  const [ink, setInk] = useState<'dark' | 'light'>('light');
  const url = api.imageUrl(v.id);
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 48;
      const context = canvas.getContext('2d');
      if (!context) return;
      try {
        context.drawImage(image, 0, 0, 48, 48);
        setInk(inkOf(context.getImageData(0, 0, 48, 48).data));
      } catch { /* Keep default ROS polarity when pixels are inaccessible. */ }
    };
    image.src = url;
    return () => { image.onload = null; };
  }, [url]);
  const tones = ink === 'dark' ? '0.93 0.80 0.24' : '0.24 0.80 0.93';
  return <>
    <filter id={id} colorInterpolationFilters="sRGB">
      <feColorMatrix type="saturate" values="0" />
      <feComponentTransfer>
        <feFuncR type="table" tableValues={tones} />
        <feFuncG type="table" tableValues={tones} />
        <feFuncB type="table" tableValues={tones} />
      </feComponentTransfer>
    </filter>
    <image href={url} width={v.width} height={v.height} filter={`url(#${id})`} onError={error} />
  </>;
}

/** Frame long corridors around their start so details survive in a 150 px card. */
function thumbBox(v: MapVersion, start: [number, number] | undefined, detail: boolean) {
  const { width, height } = v;
  if (detail && width / height > 3) {
    const span = height * 1.8;
    return [Math.max(0, Math.min(width - span, (start?.[0] ?? width / 2) - span / 2)), 0, span, height];
  }
  if (detail && height / width > 3) {
    const span = width * 1.8;
    return [0, Math.max(0, Math.min(height - span, (start?.[1] ?? height / 2) - span / 2)), width, span];
  }
  return [0, 0, width, height];
}

/** Both images and the markers use the approved map's world-to-pixel transform. */
export function Thumb({ id, v, demo, className, overview }: { id?: string | null; v?: MapVersion; demo?: boolean; className?: string; overview?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const [failedTop, setFailedTop] = useState<string>(), [failedRaster, setFailedRaster] = useState<string>();
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setNear(true); observer.disconnect(); }
    }, { rootMargin: '200px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near]);
  const originKind = (v as (MapVersion & { origin_kind?: string | null }) | undefined)?.origin_kind;
  const fieldScan = v?.source === 'SLAM' || originKind === 'FIELD_SCAN';
  const url = !fieldScan && v?.model_sha256 ? api.mapThumbUrl(v.id, v.model_sha256) : undefined;
  const top = url && url !== failedTop ? url : undefined;
  const hasMap = Boolean(id && (top || id !== failedRaster));
  // Imported maps register the start as a spawn or start waypoint.
  const start = v?.features.waypoints.find((w) => /(^|[-_])(spawn|start)$/i.test(w.id));
  const point = v && start ? toPixel(v, start.x, start.y) : undefined;
  const raster = useFit(near && hasMap && !top ? v : undefined);
  const frame = v && (top ? thumbBox(v, point, !overview) : raster.fit);
  return <span ref={ref} className={`mx-thumb${className ? ` ${className}` : ''}`} data-thumb={hasMap ? id : ''}
    data-thumb3d={near && top ? '' : undefined} aria-hidden="true">
    {!hasMap ? <small>지도 없음</small> : near && v && frame && <svg viewBox={frame.join(' ')} preserveAspectRatio="xMidYMid meet">
      {top ? <image href={top} width={v.width} height={v.height} preserveAspectRatio="none" onError={() => setFailedTop(top)} />
        : <><Occupancy key={v.id} v={v} error={() => setFailedRaster(v.id)} />{demo && !fieldScan && <FactoryImage v={v} />}</>}
      {v.features.zones.filter((z) => z.type === 'NO_GO').map((z) => <polygon key={z.id} data-thumb-zone
        points={z.polygon.map(([x, y]) => toPixel(v, x, y).join(',')).join(' ')} vectorEffect="non-scaling-stroke" />)}
      {point && <circle data-thumb-point cx={point[0]} cy={point[1]} r={Math.max(frame[2], frame[3]) / 125} vectorEffect="non-scaling-stroke" />}
    </svg>}
  </span>;
}
