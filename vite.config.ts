import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
const at = (p: string) => path.join(import.meta.dirname, p), backend = process.env.BACKEND || 'http://127.0.0.1:8787';
/** BASE_PATH is only needed when the app sits in a folder of a bigger site, for example /trade/ */
export default defineConfig(({ mode }) => ({
  base: process.env.BASE_PATH || '/', plugins: [react()], define: { __DEMO__: JSON.stringify(mode === 'demo') },
  resolve: { alias: { '@core': at('src/shared/core/index.ts'), '@ui': at('src/shared/ui/index.tsx') } }, build: { chunkSizeWarningLimit: 900 },
  server: { port: 5173, strictPort: true, proxy: { '/api': backend, '/live': { target: backend.replace(/^http/, 'ws'), ws: true, bypass: q => (q.headers.upgrade ? undefined : q.url) } } },
}));
