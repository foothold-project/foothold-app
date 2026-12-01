import type { MapVersion } from '../../contracts/ts';

export type ThumbnailGrid = Pick<MapVersion, 'width' | 'height' | 'resolution' | 'origin'>;

/** Camera bounds in meters. The top of the output points along the raster's +Y axis. */
export function thumbnailFrame({ width, height, resolution, origin: [x, y, yaw] }: ThumbnailGrid) {
  const halfWidth = width * resolution / 2, halfHeight = height * resolution / 2;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  return {
    halfWidth, halfHeight,
    x: x + halfWidth * cos - halfHeight * sin,
    y: y + halfWidth * sin + halfHeight * cos,
    upX: -sin, upY: cos,
  };
}
