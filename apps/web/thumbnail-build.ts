import { build, type Plugin, type ResolvedConfig } from 'vite';

/** Package the self-contained browser renderer next to the web assets for the API. */
export function thumbnailBuild(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'foothold-map-thumbnail',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    async writeBundle() {
      await build({
        configFile: false,
        root: config.root,
        publicDir: false,
        build: {
          outDir: `${config.build.outDir}/thumbnail-renderer`,
          emptyOutDir: true,
          lib: { entry: 'src/mapthumbnail-renderer.ts', name: 'MapThumbnail', formats: ['iife'], fileName: () => 'render.js' },
          reportCompressedSize: false,
        },
      });
    },
  };
}
