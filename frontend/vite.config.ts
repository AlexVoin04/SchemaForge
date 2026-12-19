import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) {
            return undefined;
          }
          if (normalized.includes('?worker') || normalized.includes('worker_file')) {
            return undefined;
          }
          if (
            normalized.includes('/node_modules/monaco-editor/') ||
            normalized.includes('/node_modules/@monaco-editor/')
          ) {
            return 'vendor-monaco';
          }
          if (
            normalized.includes('/node_modules/@xyflow/') ||
            normalized.includes('/node_modules/@dagrejs/') ||
            normalized.includes('/node_modules/html-to-image/')
          ) {
            return 'vendor-erd';
          }
          if (normalized.includes('/node_modules/@tanstack/')) {
            return 'vendor-tanstack';
          }
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/') ||
            normalized.includes('/node_modules/zustand/')
          ) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/lucide-react/')) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
});
