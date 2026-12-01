export const publicDemo = import.meta.env.MODE === 'public-demo';

export function demoRoute(hash: string): 'overview' | 'map' {
  return hash === '#/map' ? 'map' : 'overview';
}
