import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // PPTX/XLSX/CodeMirror previews are loaded on demand; their single-file vendor
    // chunks exceed Vite's generic 500 kB warning threshold by design.
    chunkSizeWarningLimit: 1500
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8788',
      '/health': 'http://127.0.0.1:8788',
      '/socket.io': {
        target: 'http://127.0.0.1:8788',
        ws: true
      }
    }
  }
});
