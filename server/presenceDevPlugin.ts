import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { touchPresence } from './presenceCore';

export function presenceDevPlugin(): Plugin {
  const sessions = new Map<string, number>();
  function attach(server: ViteDevServer | PreviewServer) {
    server.middlewares.use('/api/presence', (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.statusCode = 405;
        res.end();
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        let id = '';
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: unknown };
          if (typeof body.id === 'string') id = body.id;
        } catch {
          id = '';
        }
        const count = touchPresence(sessions, id, Date.now());
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify({ count }));
      });
    });
  }
  return { name: 'studio-presence', configureServer: attach, configurePreviewServer: attach };
}
