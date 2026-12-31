import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { browserTest } from '../helpers/browser.mjs';

const base = 'https://langcore-live2d-studio.togetherconsider.workers.dev';
const file = path => new URL('../../' + path, import.meta.url);
const read = path => readFileSync(file(path), 'utf8');
const about = { 'zh-CN': 'about/', en: 'en/about/', 'zh-TW': 'zh-TW/about/' };
const routes = [
  ['index.html', '/'],
  ...Object.values(about).map(path => [`public/${path}index.html`, '/' + path]),
];

browserTest('canonical pages, social previews and sitemap describe the published site', async (t, { page, origin }) => {
  if (!existsSync(file('public/characters/'))) return t.skip('Hosted pages are omitted from the source ZIP');
  await page.goto(origin + '/__blank');
  const { width, height } = PNG.sync.read(readFileSync(file('public/seo/studio-preview.png')));
  const image = base + '/seo/studio-preview.png';
  const titles = new Set();
  const descriptions = new Set();
  for (const [path, route] of routes) {
    // Parse the static documents before Studio or Vite can modify them.
    const data = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const all = selector => Array.from(doc.querySelectorAll(selector));
      return {
        title: doc.title.trim(),
        language: doc.documentElement.lang,
        canonical: all('link[rel~=canonical]').map(link => link.getAttribute('href')),
        robots: all('meta[name=robots]').map(meta => meta.content),
        meta: Object.fromEntries(all('meta[content]').map(tag => [tag.name || tag.getAttribute('property'), tag.content])),
        languages: Object.fromEntries(all('link[rel~=alternate][hreflang]').map(link => [link.hreflang, link.getAttribute('href')])),
        heading: doc.querySelector('h1')?.textContent.trim(),
        links: all('a[href]').map(link => link.getAttribute('href')),
        switchLanguage: Object.fromEntries(all('a[hreflang]').map(link => [link.hreflang, link.getAttribute('href')])),
        preview: doc.querySelector('figure img')?.getAttribute('src'),
        scripts: doc.scripts.length,
        text: doc.body.textContent,
        graph: JSON.parse(doc.querySelector('script[type="application/ld+json"]')?.textContent ?? '{}')['@graph'],
      };
    }, read(path));
    const { meta } = data;
    assert.deepEqual(data.canonical, [base + route], path);
    assert.doesNotMatch(data.robots.join(','), /\b(noindex|none)\b/i, path);
    assert.ok(data.title && meta.description?.trim(), path);
    titles.add(data.title);
    descriptions.add(meta.description);
    assert.equal(meta['og:url'], base + route, path);
    assert.equal(meta['og:image'], image, path);
    assert.equal(meta['og:image:width'], String(width), path);
    assert.equal(meta['og:image:height'], String(height), path);
    assert.equal(meta['twitter:image'], image, path);
    assert.equal(meta['twitter:card'], 'summary_large_image', path);
    if (route === '/') {
      assert.ok(data.graph.some(node => node['@type'] === 'WebSite' && node.url === base + '/'));
      const app = data.graph.find(node => node['@type'] === 'WebApplication');
      assert.equal(app.url, base + '/');
      assert.equal(app.offers.price, '0');
    } else {
      assert.ok(data.heading, path);
      assert.equal('/' + about[data.language], route, path);
      for (const mount of ['', '/studio', '/nested/studio']) {
        const home = origin + mount + '/';
        for (const suffix of ['', 'index.html']) {
          const url = origin + mount + route + suffix;
          const links = data.links.map(href => new URL(href, url)).filter(link => link.origin === origin);
          assert.ok(links.some(link => link.href === home), `No Studio link from ${url}`);
          for (const link of links) assert.ok(link.href.startsWith(home), `${link.href} leaves ${home}`);
          for (const [language, alternate] of Object.entries(about)) {
            if (route === '/' + alternate) continue;
            assert.equal(new URL(data.switchLanguage[language], url).href, home + alternate, url);
          }
          assert.equal(new URL(data.preview, url).href, home + 'seo/studio-preview.png', url);
        }
      }
      for (const [language, alternate] of Object.entries(about)) {
        assert.equal(data.languages[language], base + '/' + alternate, path);
      }
      assert.equal(data.scripts, 0, path);
      assert.match(data.text, /AGPL-3\.0-only/);
      assert.match(data.text, /CC BY-NC-ND 4\.0/);
    }
  }
  assert.equal(titles.size, routes.length);
  assert.equal(descriptions.size, routes.length);
  const listed = await page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error(doc.querySelector('parsererror').textContent);
    return Array.from(doc.querySelectorAll('urlset > url > loc'), loc => loc.textContent.trim());
  }, read('public/sitemap.xml'));
  assert.deepEqual(listed.sort(), routes.map(([, route]) => base + route).sort());
  assert.ok(read('public/robots.txt').includes('Sitemap: ' + base + '/sitemap.xml'));
});

browserTest('Studio and localized README grids link to the credited works in gallery order', async (t, { page, origin }) => {
  if (!existsSync(file('public/characters/'))) return t.skip('Workshop artwork and guides are omitted from the source ZIP');
  const pieces = JSON.parse(read('src/workshop/pieces.json'));
  await page.goto(origin + '/?mode=manual');
  await page.getByRole('button', { name: /^Workshop\./ }).click();
  const drawer = page.getByRole('region', { name: 'Workshop' });
  await drawer.waitFor();
  const cards = await drawer.locator('a:has(img)').evaluateAll(links =>
    links.map(link => [link.getAttribute('href'), link.innerText, link.querySelector('img').getAttribute('src')]));
  assert.deepEqual(cards.map(([href]) => href), pieces.map(p => p.href));
  for (const [i, [, text, src]] of cards.entries()) {
    const { author, title, cover } = pieces[i];
    assert.ok(text.includes(title.en) && text.includes(author), text);
    assert.ok(new URL(src, origin).pathname.endsWith('/' + cover), src);
  }

  for (const [locale, path] of Object.entries({
    'zh-CN': 'README.md', 'zh-TW': 'docs/README.zh-TW.md', en: 'README.en.md',
    ja: 'docs/README.ja.md', ko: 'docs/README.ko.md',
  })) {
    const grid = read(path).match(/<!-- WORKSHOP_GRID_START -->([\s\S]+?)<!-- WORKSHOP_GRID_END -->/)?.[1];
    assert.ok(grid, path);
    const { covers, credits } = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return {
        covers: Array.from(doc.images, img => [img.closest('a').getAttribute('href'), img.getAttribute('src'), img.alt]),
        credits: Array.from(doc.querySelectorAll('li'), item => {
          const link = item.querySelector('a');
          return [link.getAttribute('href'), link.textContent.trim(), item.textContent];
        }),
      };
    }, grid);
    assert.deepEqual(credits.map(([href, title]) => [href, title]), pieces.map(p => [p.href, p.title[locale]]), path);
    assert.deepEqual(covers.map(([href]) => href), pieces.map(p => p.href), path);
    assert.deepEqual(covers.map(([, src]) => new URL(src, file(path)).href),
      pieces.map(p => file('docs/workshop/' + p.cover).href), path);
    for (const [i, { title, author }] of pieces.entries()) {
      const alt = covers[i][2];
      assert.ok(alt.includes(title[locale]) && alt.includes(author), path + ' ' + alt);
      assert.ok(credits[i][2].includes(author), path + ' ' + author);
    }
  }
});
