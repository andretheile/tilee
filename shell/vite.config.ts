import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Writes a script tag for the page's first, small script (src/early.ts) into the built index.html,
 * before the main script. Vite folds every script of index.html into one entry, which would make it
 * part of the large main script and too late to be of use; it is an entry of its own here. In dev
 * mode nothing is added: the German catalog is a file there like any other, and speed is not the point.
 */
function earlyScript(): Plugin {
  return {
    name: 'tilee-early-script',
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        const early = Object.values(context.bundle ?? {}).find((file) => file.type === 'chunk' && file.isEntry && file.name === 'early');
        if (!early) return html;
        return html.replace(/(\s*)(<script type="module"[^>]*>)/, `$1<script type="module" crossorigin src="/${early.fileName}"></script>$1$2`);
      },
    },
  };
}

// In dev mode the hub runs this config in middleware mode (see hub/src/hub.ts), so the shell, the
// API and hot reload all share http://localhost:4400.
export default defineConfig({
  plugins: [react(), earlyScript()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rolldownOptions: {
      input: { index: 'index.html', early: 'src/early.ts' },
    },
  },
});
