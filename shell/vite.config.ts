import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In dev mode the hub runs this config in middleware mode (see hub/src/hub.ts), so the shell, the
// API and hot reload all share http://localhost:4400.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
  },
});
