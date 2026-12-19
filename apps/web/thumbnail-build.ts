import { build, type Plugin, type ResolvedConfig } from 'vite';

/** Package the self-contained browser renderers next to the web assets: map thumbnails (API) and sim photos (sim agent). */
export function thumbnailBuild(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'foothold-map-thumbnail',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    async writeBundle() {
      for (const [dir, entry, name] of [['thumbnail-renderer', 'src/mapthumbnail-renderer.ts', 'MapThumbnail'],
                                        ['simcam-renderer', 'src/simcam-renderer.ts', 'SimCamera']]) {
        await build({
          configFile: false,
          root: config.root,
          publicDir: false,
          build: {
            outDir: `${config.build.outDir}/${dir}`,
            emptyOutDir: true,
            lib: { entry, name, formats: ['iife'], fileName: () => 'render.js' },
            reportCompressedSize: false,
          },
        });
      }
    },
  };
}
