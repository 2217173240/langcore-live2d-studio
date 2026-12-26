import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStudioShareUrl } from '../src/bridge/shareUrl.ts';
import {
  findMd3Backdrop,
  MD3_BACKDROPS,
  md3BackdropLabel,
  parseMd3BackdropParam,
} from '../src/stage/md3Backdrops.ts';

test('MD3 backdrops have unique ids and opaque hex colours', () => {
  const ids = MD3_BACKDROPS.map((backdrop) => backdrop.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const backdrop of MD3_BACKDROPS) {
    assert.match(backdrop.color, /^#[0-9a-f]{6}$/i);
  }
});

test('findMd3Backdrop resolves known ids only', () => {
  assert.equal(findMd3Backdrop('primary-container-dark')?.color.toUpperCase(), '#4F378B');
  assert.equal(findMd3Backdrop('nope'), null);
  assert.equal(findMd3Backdrop(null), null);
  assert.equal(findMd3Backdrop(''), null);
});

test('md3BackdropLabel names the role and the tone', () => {
  assert.equal(md3BackdropLabel(findMd3Backdrop('surface-light')), 'Surface · Light');
  assert.equal(
    md3BackdropLabel(findMd3Backdrop('tertiary-container-dark')),
    'Tertiary Container · Dark'
  );
});

test('published md3- share links select the requested backdrop and reject unknown values', () => {
  for (const backdrop of MD3_BACKDROPS) {
    const link = buildStudioShareUrl({
      baseHref: 'https://studio.example/', characterId: 'langcore', trackingMode: 'manual',
      zoom: 1, panX: 0, panY: 0, backgroundStyle: 'md3', backgroundColorId: backdrop.id,
    });
    assert.equal(new URL(link).searchParams.get('bg'), 'md3-' + backdrop.id);
    assert.equal(parseMd3BackdropParam('md3-' + backdrop.id), backdrop.id);
  }
  assert.equal(parseMd3BackdropParam('md3-unknown'), null);
  assert.equal(parseMd3BackdropParam('md3-'), null);
  assert.equal(parseMd3BackdropParam('dark'), null);
  assert.equal(parseMd3BackdropParam('surface-light'), null);
  assert.equal(parseMd3BackdropParam(null), null);
});
