import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const clientDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(clientDir, '..');

export default defineConfig(({ mode }) => {
  /*
   * Env lives in the repo root so client and server read one file.
   *
   * Caveat worth knowing about: Vite promotes a NODE_ENV found in an env file
   * into the build's own NODE_ENV. Our shared .env sets NODE_ENV=development
   * for the *server*, and left alone that would make `vite build` emit a
   * development React bundle — roughly twice the size, full of dev-only
   * warnings, and slower. The build script therefore sets NODE_ENV=production
   * explicitly, which Vite honours over the env file. Do not remove it.
   */
  const env = loadEnv(mode, repoRoot, '');
  const serverPort = Number(env.PORT ?? 8080);
  const proxyTarget = `http://localhost:${serverPort}`;

  return {
    root: clientDir,
    envDir: repoRoot,
    plugins: [react()],

    resolve: {
      alias: {
        '@shared': path.resolve(repoRoot, 'shared'),
        '@': path.resolve(clientDir, 'src'),
      },
    },

    server: {
      port: 5173,
      strictPort: false,
      // Serving the shared protocol module means reading one directory above
      // the Vite root; this allowlists exactly that.
      fs: { allow: [repoRoot] },
      /*
       * Proxying /api and /ws keeps dev single-origin, which matters more than
       * it looks: the app derives its WebSocket URL from window.location, so
       * dev and production take the same code path, and there is no CORS or
       * mixed-origin cookie behaviour to reason about.
       */
      proxy: {
        '/api': { target: proxyTarget, changeOrigin: false },
        '/ws': { target: proxyTarget, ws: true, changeOrigin: false },
      },
    },

    preview: {
      port: 4173,
      proxy: {
        '/api': { target: proxyTarget, changeOrigin: false },
        '/ws': { target: proxyTarget, ws: true, changeOrigin: false },
      },
    },

    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: true,
      target: 'es2022',
    },
  };
});
