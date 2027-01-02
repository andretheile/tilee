import http from 'node:http';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { broughtBy } from './parts-of-page.ts';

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

/** The names of files that import each other in a circle, in the order they do, or null: `files` says what each of them imports. */
export function circleOf(files: Record<string, string[]>): string[] | null {
  const through = new Set<string>();
  const follow = (file: string, path: string[]): string[] | null => {
    if (path.includes(file)) return path.slice(path.indexOf(file));
    if (through.has(file)) return null;
    for (const next of files[file] ?? []) {
      const circle = follow(next, [...path, file]);
      if (circle) return circle;
    }
    through.add(file);
    return null;
  };
  for (const file of Object.keys(files)) {
    const circle = follow(file, []);
    if (circle) return circle;
  }
  return null;
}

/**
 * Ends the build when files of the page import each other in a circle. One of them then runs before what it needs
 * is there, and the page may not start at all, while its types and its tests know nothing of files.
 */
function noCircles(): Plugin {
  return {
    name: 'tilee-no-circles',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file.imports] as const] : []));
      const circle = circleOf(Object.fromEntries(files));
      if (circle) this.error(`These files of the page import each other: ${circle.join(', ')}`);
    },
  };
}

const inSource = (id: string): string => path.relative(path.resolve(import.meta.dirname, 'src'), id.split('?')[0]!);

/**
 * The plain chat, a page of its own, has a little in common with nearly every part. A file for each such set would be
 * several more for everybody's board, so these sets are put together, at the price of a few KB that a page would not need.
 * What only the chat needs stays by itself, and what it has in common with others is never put to something that it does not
 * need: page/TalkApp.tsx and page/session.ts each say how the page asks the hub as soon as their file is there, and one
 * page has one session.
 */
function withPlainChat(parts: string[]): string[] {
  if (!parts.includes('TalkApp') || parts.length === 1 || parts.includes('NoticePage')) return parts;
  if (parts.includes('index')) return ['SignedIn', 'index', 'NoticePage', 'SelfHostPage', 'TalkApp'];
  return parts.includes('Wall') ? ['BoardApp', 'SignedIn', 'TalkApp', 'Wall', 'VisitorBoard'] : ['BoardApp', 'SignedIn', 'TalkApp'];
}

/**
 * Which of the page's code goes into which file. Left alone, the bundler makes a file of its own for
 * every set of parts (src/chunks.ts) that share some code, dozens of them, and a page waits for each. The first group
 * that takes a module has it:
 *
 * - what the first script needs, which must stay small and is all it waits for;
 * - what every page needs, one file: all that the main script imports itself;
 * - what several parts share, a file for each set of them, the largest sets first: what a file imports is then in one
 *   that at least the same parts need, and no two files import each other;
 * - the rest of the page of somebody signed in, one file, also what the parts after it need too: they come when it is there;
 * - what only those parts share, a file for each set of them.
 */
function chunks() {
  const sets = new Map<string, { parts: string[]; files: Set<string> }>();
  for (const [file, by] of broughtBy('main.tsx', 'page/SignedIn.tsx')) {
    const parts = withPlainChat(by.map((part) => path.parse(part).name));
    const name = parts.join('~');
    if (!sets.has(name)) sets.set(name, { parts, files: new Set() });
    sets.get(name)!.files.add(file);
  }
  // Of sets as large as each other, one that withPlainChat put together comes last: a part of it needs less than its name says.
  const together = ({ parts }: { parts: string[] }) => Number(parts.includes('TalkApp') && !parts.includes('NoticePage'));
  const shared = [...sets]
    .filter(([name, { parts }]) => parts.length > 1 || name === 'SignedIn' || name === 'BoardApp')
    .sort(([, a], [, b]) => b.parts.length - a.parts.length || together(a) - together(b));
  return [
    { name: 'first', test: /[\\/]src[\\/](?:i18n[\\/]which|page[\\/]board-shown)\.ts$|preload-helper/ },
    { name: 'base', tags: ['$initial' as const], test: (id: string) => !id.endsWith('early.ts') },
    ...shared.map(([name, { parts, files }]) => ({ name: parts.length > 1 ? `shared~${name}` : name, test: (id: string) => files.has(inSource(id)) })),
    { name: 'shared', minShareCount: 2, entriesAware: true },
  ];
}

/**
 * The door of an area (src/<area>/index.ts), or of what asks the hub (src/server/), only passes on what stands behind
 * it: who imports a name through it brings the file behind that name, and not all the others. Without this the page
 * that signs in, which shows the first tiles to try, would bring all of the gallery.
 */
export const DOOR = /[\\/]src[\\/]\w+[\\/]index\.ts$/;

export default defineConfig({
  plugins: [react(), earlyScript(), noCircles(), ...(process.env.HUB ? [behindVite(process.env.HUB)] : [])],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rolldownOptions: {
      input: { index: 'index.html', early: 'src/early.ts' },
      treeshake: { moduleSideEffects: [{ test: DOOR, sideEffects: false }] },
      output: { codeSplitting: { groups: chunks() } },
    },
  },
});
