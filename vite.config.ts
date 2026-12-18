import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Dev-only endpoint: the app POSTs each logged game (src/ui/game-logger.ts)
 *  here after every move, and it's written to game-logs/<id>.json so games
 *  played in the browser can be analysed offline (scripts/analyse-game-logs.ts). */
function gameLogSink(): Plugin {
  const dir = join(process.cwd(), 'game-logs');
  return {
    name: 'game-log-sink',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__gamelog', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          try {
            const rec = JSON.parse(body) as { id?: string };
            const id = String(rec.id ?? '').replace(/[^0-9A-Za-z-]/g, '');
            if (!id) throw new Error('missing id');
            mkdirSync(dir, { recursive: true });
            writeFileSync(join(dir, `${id}.json`), body);
            res.statusCode = 204;
          } catch {
            res.statusCode = 400;
          }
          res.end();
        });
      });
    },
  };
}

export default defineConfig({
  // Relative asset paths so the build works under a GitHub Pages project path (/<repo>/).
  base: './',
  plugins: [gameLogSink()],
  server: { watch: { ignored: ['**/game-logs/**'] } },
});
