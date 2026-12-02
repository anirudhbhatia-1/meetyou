import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** In dev the preview tags stay relative; web/server fills in the real origin (DESIGN §7.7). */
const devPublicOrigin: Plugin = {
  name: 'dev-public-origin',
  apply: 'serve',
  transformIndexHtml: (html) => html.replaceAll('__PUBLIC_ORIGIN__', ''),
};

/** Library web app (D-07). Static build; hosting is decided in ADR-0006. */
export default defineConfig({
  plugins: [react(), devPublicOrigin],
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
});
