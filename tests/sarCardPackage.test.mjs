import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchGitHubPackage } from '../src/packages/githubPackageRepo.ts';
import { itemFromFile, itemSlug } from '../src/sarCard/sarPresets.ts';

const RAW = 'https://raw.githubusercontent.com/Fan/sar-cards/main';
const CDN = 'https://cdn.jsdelivr.net/gh/Fan/sar-cards@main';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const card = (face, extra = {}) => ({
  format: 'langcore-sar-card',
  version: 1,
  kind: 'card',
  name: 'Gold',
  face: { title: '金', rarity: 'SSR', fit: { scale: 1.2, x: 0, y: 40 }, ...face },
  effect: { pattern: 4, material: 3, lighting: 2, motif: 1, holo: 120, glass: 90, sand: 80, depth: 100, colors: { metalTint: '#ffb347' } },
  settings: { back: 1, angle: 14, motion: 80, speed: 100 },
  ...extra,
});

function mockFetch(files) {
  const seen = [];
  const impl = async (url) => {
    seen.push(url);
    const body = files[url];
    if (!body) return { ok: false, status: 404 };
    return { ok: true, status: 200, json: async () => body };
  };
  return { impl, seen };
}

test('langcore.json sarCards: relative pictures become jsDelivr URLs, unsafe cards are skipped', async () => {
  const { impl } = mockFetch({
    [`${RAW}/langcore.json`]: {
      schema: 1,
      name: 'Fan cards',
      author: 'Fan',
      sarCards: [
        'sar-cards/gold.sarcard.json',
        { file: 'sar-cards/inline.sarcard.json' },
        'sar-cards/escape.sarcard.json',
        'sar-cards/offsite.sarcard.json',
        '../outside.sarcard.json',
        'sar-cards/gold.sarcard.json',
      ],
    },
    [`${RAW}/sar-cards/gold.sarcard.json`]: card({ character: 'gold/char.png', frame: 'gold/frame.png' }),
    [`${RAW}/sar-cards/inline.sarcard.json`]: card({ character: PNG }, { name: 'Inline', author: 'Someone' }),
    [`${RAW}/sar-cards/escape.sarcard.json`]: card({ character: '../../secret.png' }),
    [`${RAW}/sar-cards/offsite.sarcard.json`]: card({ character: 'https://evil.example/x.png' }),
  });
  const pkg = await fetchGitHubPackage('Fan/sar-cards', impl);
  assert.equal(pkg.sarCards.length, 2);

  const [gold, inline] = pkg.sarCards;
  assert.equal(gold.face.character, `${CDN}/sar-cards/gold/char.png`);
  assert.equal(gold.face.frame, `${CDN}/sar-cards/gold/frame.png`);
  assert.deepEqual(gold.face.fit, { scale: 1.2, x: 0, y: 40 });
  assert.equal(gold.effect.colors.metalTint, '#ffb347');
  assert.equal(gold.author, 'Fan');
  assert.equal(gold.id, 'Fan/sar-cards:sar:sar-cards/gold.sarcard.json');
  assert.deepEqual(gold.source, { repoSpec: 'Fan/sar-cards', repoUrl: 'https://github.com/Fan/sar-cards', file: 'sar-cards/gold.sarcard.json' });

  assert.equal(inline.face.character, PNG);
  assert.equal(inline.author, 'Someone');
  assert.deepEqual(pkg.characters, []);
});

test('repos without sarCards still load and report an empty list', async () => {
  const { impl } = mockFetch({ [`${RAW}/langcore.json`]: { schema: 1, name: 'Plain' } });
  const pkg = await fetchGitHubPackage('Fan/sar-cards', impl);
  assert.deepEqual(pkg.sarCards, []);
});

test('card files accept data URLs and GitHub CDN URLs only, and slugs drop folder and suffix', () => {
  assert.equal(itemFromFile(card({ character: `${CDN}/a.webp` })).face.character, `${CDN}/a.webp`);
  assert.throws(() => itemFromFile(card({ character: 'https://evil.example/a.png' })));
  assert.throws(() => itemFromFile(card({ character: 'data:image/svg+xml;base64,PHN2Zz4=' })));
  // Without a repo there is nothing to resolve a relative path against.
  assert.throws(() => itemFromFile(card({ character: 'char.png' })));
  assert.equal(itemSlug('sar-cards/gold.sarcard.json'), 'gold');
  assert.equal(itemSlug('x.json'), 'x');
});
