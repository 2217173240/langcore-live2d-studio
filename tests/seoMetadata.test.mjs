import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const base = 'https://langcore-live2d-studio.togetherconsider.workers.dev';
const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const routes = [
  ['index.html', '/'],
  ['public/about/index.html', '/about/'],
  ['public/en/about/index.html', '/en/about/'],
  ['public/zh-TW/about/index.html', '/zh-TW/about/'],
];

test('canonical pages have distinct titles, descriptions and consistent social previews', () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const [file, route] of routes) {
    const html = read(file);
    const canonical = [...html.matchAll(/rel="canonical" href="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(canonical, [base + route], file);
    assert.ok(!/name="robots" content="[^"]*noindex/i.test(html), file);
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = html.match(/name="description" content="([^"]+)"/)?.[1];
    assert.ok(title && description, file);
    titles.add(title);
    descriptions.add(description);
    assert.ok(html.includes('property="og:url" content="' + base + route + '"'), file);
    assert.ok(html.includes('property="og:image" content="' + base + '/seo/studio-preview.png"'), file);
    assert.ok(html.includes('name="twitter:card" content="summary_large_image"'), file);
  }
  assert.equal(titles.size, routes.length);
  assert.equal(descriptions.size, routes.length);
  const png = readFileSync(new URL('../public/seo/studio-preview.png', import.meta.url));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 1366);
  assert.equal(png.readUInt32BE(20), 854);
});

test('sitemap and the reciprocal language pages are consistent, with real HTML content', () => {
  const sitemap = read('public/sitemap.xml');
  assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]), routes.map(([, route]) => base + route));
  assert.ok(read('public/robots.txt').includes('Sitemap: ' + base + '/sitemap.xml'));
  for (const [path, route] of routes.slice(1)) {
    const html = read(path);
    assert.match(html, /<h1>[^<]+<\/h1>/);
    const links = [...html.matchAll(/<a[^>]+href="([^"]+)"/g)].map(m => m[1]);
    const preview = html.match(/<figure><img[^>]+src="([^"]+)"/)?.[1];
    const switchHref = html.match(/<a[^>]+href="([^"]+)"[^>]+hreflang="([^"]+)"/);
    assert.ok(preview, route);
    assert.ok(switchHref, route);
    const expectedAlt = route === '/about/' ? 'en/about/' : 'about/';
    for (const mount of ['', '/studio', '/nested/studio']) {
      const home = base + mount + '/';
      for (const suffix of ['', 'index.html']) {
        const pageUrl = base + mount + route + suffix;
        const resolved = links.map(href => new URL(href, pageUrl)).filter(u => u.origin === base);
        assert.ok(resolved.some(u => u.href === home), `No Studio link from ${pageUrl}`);
        for (const u of resolved) assert.ok(u.href.startsWith(home), `${u.href} leaves ${home}`);
        assert.equal(new URL(switchHref[1], pageUrl).href, home + expectedAlt, pageUrl);
        assert.equal(new URL(preview, pageUrl).href, home + 'seo/studio-preview.png', pageUrl);
      }
    }
    assert.ok(html.includes('hreflang="zh-CN" href="' + base + '/about/"'), route);
    assert.ok(html.includes('hreflang="en" href="' + base + '/en/about/"'), route);
    assert.ok(html.includes('hreflang="zh-TW" href="' + base + '/zh-TW/about/"'), route);
    assert.ok(!/<script\b/i.test(html), route);
    assert.match(html, /AGPL-3\.0-only/);
    assert.match(html, /CC BY-NC-ND 4\.0/);
  }
  const root = read('index.html');
  const json = root.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(json);
  const graph = JSON.parse(json)['@graph'];
  assert.ok(graph.some(node => node['@type'] === 'WebSite' && node.url === base + '/'));
  const app = graph.find(node => node['@type'] === 'WebApplication');
  assert.equal(app.url, base + '/');
  assert.equal(app.offers.price, '0');
});
