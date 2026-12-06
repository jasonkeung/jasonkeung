import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const api = `http://127.0.0.1:${process.env.PORT || 3030}`;

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/web' },
  server: {
    port: 5174,
    strictPort: true,
    proxy: { '/api/voice/ws': { target: api, ws: true }, '/api': api, '/healthz': api },
  },
});
