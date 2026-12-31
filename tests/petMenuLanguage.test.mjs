import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { launchPet } from './helpers/petWindow.mjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

let vite;
let i18n;

before(async () => {
  vite = await createServer({
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true },
  });
  i18n = await vite.ssrLoadModule('/src/i18n/translations.tsx');
});

after(() => vite.close());

function translationsFor(locale) {
  let t;
  const Probe = () => {
    t = i18n.useI18n().t;
    return null;
  };
  globalThis.window = { localStorage: { getItem: () => locale } };
  try {
    renderToStaticMarkup(createElement(i18n.I18nProvider, null, createElement(Probe)));
  } finally {
    delete globalThis.window;
  }
  return t;
}

async function startPetMain(t) {
  const { api, tray } = await launchPet(t);
  return {
    labels: () => Array.from(tray.menu.items, item => item.label).filter(Boolean),
    sync: api.syncTrayState,
    toggle: label => tray.menu.items.find(item => item.label === label).click(),
  };
}

const CHARACTERS = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
];

function expectedLabels(m, visible = true) {
  return [
    visible ? m.hide : m.show,
    m.webcam,
    m.calibrate,
    m.microphone,
    m.autoExpression,
    m.switchCharacter,
    m.clickThrough,
    m.captureProtection,
    m.resetBounds,
    m.reload,
    m.close,
  ];
}

test('the pet menu shows the labels of every Studio language and follows a language change', async t => {
  const pet = await startPetMain(t);
  for (const { id } of i18n.LOCALES) {
    const { petMenu } = translationsFor(id);
    pet.sync({ characters: CHARACTERS, menuLabels: petMenu });
    assert.deepEqual(pet.labels(), expectedLabels(petMenu), id);
    pet.toggle(petMenu.hide);
    assert.deepEqual(pet.labels(), expectedLabels(petMenu, false), id);
    pet.toggle(petMenu.show);
  }
});

test('the pet menu is in English until the page sends its labels', async t => {
  const pet = await startPetMain(t);
  pet.sync({ characters: CHARACTERS });
  assert.deepEqual(pet.labels(), expectedLabels(translationsFor('en').petMenu));
});

test('the main process ignores malformed menu labels', async t => {
  const pet = await startPetMain(t);
  const { petMenu } = translationsFor('ja');
  pet.sync({ characters: CHARACTERS, menuLabels: petMenu });

  for (const menuLabels of [null, 'text', 7, [], ['x']]) {
    pet.sync({ menuLabels });
    assert.deepEqual(pet.labels(), expectedLabels(petMenu));
  }
  for (const bad of [undefined, null, 7, {}, '', '   ', 'x'.repeat(101)]) {
    pet.sync({ menuLabels: { ...petMenu, close: bad } });
    assert.deepEqual(pet.labels(), expectedLabels(petMenu));
  }
  pet.sync({ menuLabels: { ...petMenu, unknown: 'extra', close: 'Quit' } });
  assert.deepEqual(pet.labels(), expectedLabels({ ...petMenu, close: 'Quit' }));
});

test('auto-expression menu checkbox reflects synced state and emits toggle-auto-expression on click', async t => {
  const { api, tray } = await launchPet(t);
  const { petMenu } = translationsFor('zh-CN');
  const actions = [];
  api.onMainAction(action => actions.push(action.type));
  api.syncTrayState({ characters: CHARACTERS, menuLabels: petMenu });
  const item = () => tray.menu.items.find(i => i.label === petMenu.autoExpression);
  assert.equal(item().type, 'checkbox');
  assert.equal(item().checked, true);
  api.syncTrayState({ autoExpressionEnabled: false });
  assert.equal(item().checked, false);
  item().click();
  assert.deepEqual(actions, ['toggle-auto-expression']);
});
