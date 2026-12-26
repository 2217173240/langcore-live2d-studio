import { after, test } from 'node:test';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { agentDriverPlugin } from '../../server/agentDriverPlugin.ts';
import { obsBridgePlugin } from '../../server/obsBridgePlugin.ts';
import { petBridgePlugin } from '../../server/petBridgePlugin.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const chrome = process.env.CHROME_PATH || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  linux: '/opt/google/chrome/chrome',
  win32: join(process.env.PROGRAMFILES ?? '', 'Google/Chrome/Application/chrome.exe'),
}[process.platform];
const skip = !process.env.CHROME_PATH && process.env.REQUIRE_BROWSER_TESTS !== '1' &&
  !existsSync(chrome) && 'Install Chrome or set CHROME_PATH to run browser tests';

let shared, browser, server, cacheDir, activeTest;
async function startBrowser() {
  cacheDir = mkdtempSync(join(tmpdir(), 'studio-vite-'));
  const agentRoot = join(cacheDir, 'agent');
  server = await createServer({
    root, configFile: false, cacheDir, envFile: false,
    plugins: [
      react(), tailwindcss(),
      {
        name: 'test-document',
        configureServer(vite) {
          vite.middlewares.use((req, res, next) => {
            res.setHeader('Permissions-Policy',
              'camera=(), microphone=(), gyroscope=(), accelerometer=(), clipboard-write=(), clipboard-read=()');
            if (req.url === '/__blank') {
              res.setHeader('Content-Type', 'text/html');
              return res.end('<!doctype html><html><body></body></html>');
            }
            // Only recording tests may upload, and only into this file's temporary Agent root.
            if ((req.url.startsWith('/api/pet/') && req.method !== 'GET') ||
              req.url.startsWith('/api/agent/audio/') ||
              (req.url.startsWith('/api/agent/upload-export') && !activeTest?.agentExports)) {
              return res.writeHead(405).end();
            }
            if (activeTest?.middleware) return activeTest.middleware(req, res, next);
            next();
          });
        },
      },
      obsBridgePlugin(), petBridgePlugin(), agentDriverPlugin(agentRoot),
    ],
    server: {
      host: '127.0.0.1',
      ...(process.env.BROWSER_TEST_PORT && { port: Number(process.env.BROWSER_TEST_PORT), strictPort: true }),
      hmr: false, watch: null,
      fs: { allow: [root, realpathSync(join(root, 'node_modules')), cacheDir] },
    },
  });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const graphics = process.platform === 'darwin'
    ? ['--enable-gpu', '--use-angle=metal']
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  browser = await chromium.launch({
    executablePath: chrome, headless: true,
    args: ['--mute-audio', ...graphics,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  return { browser, origin, agentRoot };
}

after(async () => {
  try {
    await Promise.all([browser?.close(), server?.close()]);
  } finally {
    if (cacheDir) rmSync(cacheDir, { recursive: true, force: true });
  }
});

// One local Studio and browser per file. Each case gets a clean storage and permission scope.
export function browserTest(name, run, options = {}) {
  test(name, { skip, timeout: options.timeout ?? 60_000 }, async (t) => {
    const { browser, origin, agentRoot } = await (shared ??= startBrowser());
    const viewport = { width: 1440, height: 960 };
    // A context-wide viewport would also stretch Document PiP windows to desktop size.
    const context = await browser.newContext({ locale: 'en-US', viewport: options.nativePopups ? null : viewport });
    activeTest = options;
    t.after(async () => {
      activeTest = undefined;
      await context.close();
    });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    if (options.nativePopups) await page.setViewportSize(viewport);
    page.setDefaultTimeout(15_000);
    await run(t, { browser, origin, context, page, httpServer: server.httpServer, agentRoot });
  });
}
