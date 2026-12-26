#!/usr/bin/env node
/**
 * Local static server fixture over `dist/` for testing slow and failed lazy JS chunks
 * (e.g. stale hashed assets after deployment or transient network failures) in a real browser.
 *
 * Control endpoints (loopback only):
 *   POST /__fixture/config   JSON: { rules: [{ match: "PrivacyConfirmDialog", status?: 404, delayMs?: 800, remaining?: 1 }] }
 *   POST /__fixture/reset    Clears all fault rules and request log
 *   GET  /__fixture/log      Returns recorded asset requests + active rules
 *
 * CLI usage:
 *   node scripts/qa/lazy-chunk-fixture.mjs [--dir dist] [--port 4189]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.m4a': 'audio/mp4',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
};

function normalizeRules(rawRules) {
  if (!Array.isArray(rawRules)) return [];
  const out = [];
  for (const r of rawRules) {
    if (!r || typeof r.match !== 'string' || r.match.length === 0) continue;
    out.push({
      match: r.match,
      status: Number.isInteger(r.status) ? r.status : 200,
      delayMs: Number.isFinite(r.delayMs) && r.delayMs > 0 ? Math.min(r.delayMs, 30_000) : 0,
      remaining:
        Number.isInteger(r.remaining) && r.remaining > 0 ? r.remaining : null,
    });
  }
  return out;
}

export function createLazyChunkFixtureServer({ distDir, initialRules = [] } = {}) {
  const rootDir = path.resolve(distDir);
  let rules = normalizeRules(initialRules);
  const requests = [];

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/__fixture/reset' && req.method === 'POST') {
      rules = [];
      requests.length = 0;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (pathname === '/__fixture/log' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ rules, requests }));
      return;
    }

    if (pathname === '/__fixture/config' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(raw || '{}');
          rules = normalizeRules(parsed.rules);
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, rules }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'Invalid JSON' }));
        }
      });
      return;
    }

    const matchedRule = rules.find(
      (r) => (r.remaining === null || r.remaining > 0) && pathname.includes(r.match)
    );
    if (matchedRule && matchedRule.remaining !== null) {
      matchedRule.remaining -= 1;
    }

    const serveResponse = () => {
      if (matchedRule && matchedRule.status >= 400) {
        requests.push({ pathname, status: matchedRule.status, delayMs: matchedRule.delayMs });
        res.writeHead(matchedRule.status, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(`Simulated chunk failure (${matchedRule.status}) for ${pathname}`);
        return;
      }

      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      let filePath = path.resolve(rootDir, relPath);
      if (!filePath.startsWith(rootDir + path.sep) && filePath !== rootDir) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      requests.push({ pathname, status: 200, delayMs: matchedRule?.delayMs ?? 0 });
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(filePath).pipe(res);
    };

    if (matchedRule && matchedRule.delayMs > 0) {
      setTimeout(serveResponse, matchedRule.delayMs);
    } else {
      serveResponse();
    }
  });

  return {
    server,
    setRules(nextRules) {
      rules = normalizeRules(nextRules);
    },
    getLog() {
      return { rules: [...rules], requests: [...requests] };
    },
    async listen(port = 0, host = '127.0.0.1') {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });
      const addr = server.address();
      return {
        host,
        port: typeof addr === 'object' && addr ? addr.port : port,
        url: `http://${host}:${typeof addr === 'object' && addr ? addr.port : port}`,
      };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  let dir = 'dist';
  let port = 4189;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dir' && args[i + 1]) dir = args[++i];
    if (args[i] === '--port' && args[i + 1]) port = Number(args[++i]);
  }
  const fixture = createLazyChunkFixtureServer({ distDir: dir });
  const info = await fixture.listen(port);
  console.log(`Lazy chunk fixture server ready at ${info.url} (serving ${path.resolve(dir)})`);
}
