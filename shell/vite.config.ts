import http from 'node:http';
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

/**
 * In development (`pnpm dev`) the hub at `hub` has everything but the page's code: `/api/` and the like go to it as
 * they are, and so does whoever opens a page. Its document, which is index.html with what only the hub knows, then
 * gets what Vite needs in it.
 */
function behindVite(hub: string): Plugin {
  return {
    name: 'tilee-behind-vite',
    apply: 'serve',
    config: () => ({
      server: {
        // The hub says which names it is asked by, so it gets the name as the browser sent it.
        proxy: Object.fromEntries(['/api', '/.well-known', '/manifest.webmanifest'].map((path) => [path, { target: hub, changeOrigin: false }])),
        ws: { port: Number(process.env.RELOAD_PORT) },
      },
    }),
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' || !req.headers.accept?.includes('text/html')) return next();
        const asked = http.request(new URL(req.url ?? '/', hub), { headers: { ...req.headers, 'accept-encoding': 'identity' } }, async (answer) => {
          const chunks: Buffer[] = [];
          for await (const chunk of answer) chunks.push(chunk as Buffer);
          const body = Buffer.concat(chunks).toString('utf8');
          const isDocument = answer.statusCode === 200 && answer.headers['content-type']?.startsWith('text/html');
          // Vite writes scripts into the document, which the hub's policy for the page refuses.
          const { 'content-security-policy': _, 'content-length': __, ...headers } = answer.headers;
          res.writeHead(answer.statusCode ?? 502, headers).end(isDocument ? await server.transformIndexHtml(req.url ?? '/', body) : body);
        });
        asked.on('error', next);
        asked.end();
      });
    },
  };
}

/**
 * Which of the page's code goes into which file. Left alone, the bundler makes a file of its own for
 * every set of parts (src/chunks.ts) that share some code, more than twenty of them. The first group
 * that takes a module has it:
 *
 * - what the first script needs, which must stay small and is all it waits for;
 * - what every page needs, one file: all that the main script imports itself;
 * - what several parts share, a file for each set of them, but a small one goes into its neighbour's.
 */
const CHUNKS = [
  { name: 'first', test: /[\\/]src[\\/](?:i18n[\\/]which|board-shown)\.ts$|preload-helper/ },
  { name: 'base', tags: ['$initial' as const], test: (id: string) => !id.endsWith('early.ts') },
  { name: 'shared', minShareCount: 2, entriesAware: true, entriesAwareMergeThreshold: 10_000 },
];

/**
 * The door of an area (src/<area>/index.ts), or of what asks the hub (src/server/), only names what lies behind it: who
 * imports a name through it brings the file behind that name, and not all the others. Without this the page that signs
 * in, which shows the first tiles to try, would bring all of the gallery.
 */
export const DOOR = /[\\/]src[\\/](?:server|agents|tile|entry|board|day|chat|notes|sharing|gallery|workbench|settings|help)[\\/]index\.ts$/;

export default defineConfig({
  plugins: [react(), earlyScript(), ...(process.env.HUB ? [behindVite(process.env.HUB)] : [])],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rolldownOptions: {
      input: { index: 'index.html', early: 'src/early.ts' },
      treeshake: { moduleSideEffects: [{ test: DOOR, sideEffects: false }] },
      output: { codeSplitting: { groups: CHUNKS } },
    },
  },
});
