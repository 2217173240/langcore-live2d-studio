import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

const locales = ['en', 'zh-CN', 'zh-TW', 'ja', 'ko'];
const endpoint = '/api/voice/memory';
const draft = 'hello,world 你好あカ한';
const overBudget = '字'.repeat(201);

function snapshot() {
  const updatedAt = 1798620000000;
  return {
    ok: true, revision: 3, writerEpoch: crypto.randomUUID(),
    limits: { permanentMemoryUnits: 100, notesPerTask: 8, unitsPerNote: 1000 },
    permanentMemory: { text: 'Keep it short', units: 3, updatedAt },
    tasks: [
      { taskId: '1', externalId: 'A', title: 'Inspect default rig', voiceAlias: 'rig check', status: 'paused',
        revision: 1, updatedAt, notes: [{ slot: 2, text: 'Check <textures>', units: 2, updatedAt }] },
      { taskId: '2', externalId: 'B', title: 'Test audio', voiceAlias: null, status: 'completed',
        revision: 2, updatedAt, notes: [] },
    ],
  };
}

async function openDrawer(page, origin) {
  await page.goto(origin + '/?mode=manual&voiceLab=1');
  await page.locator('#voice-lab .lab-live > summary').click();
  await page.locator('[data-voice-mode="sim"]').click();
  const drawer = page.locator('#voice-lab details.lab-memory[data-voice-memory]');
  assert.equal(await drawer.evaluate(node => node.open), false);
  await drawer.locator('summary').click();
  return drawer;
}

browserTest('Memory & Notes saves a draft, isolates shortcuts, localizes a 422 and safely resets history',
  async (_, { page, origin }) => {
    const memory = snapshot();
    const writes = [];
    await page.route('**/api/voice/memory**', route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' && path === endpoint) return route.fulfill({ json: memory });
      const body = request.postDataJSON();
      writes.push({ path, body, method: request.method() });
      if (path === endpoint + '/permanent') {
        if (body.text === overBudget) return route.fulfill({ status: 422,
          json: { ok: false, error: 'MEMORY_BUDGET_EXCEEDED', used: 101, limit: 100 } });
        memory.permanentMemory = { text: body.text, units: 5, updatedAt: Date.now() };
      } else if (path === endpoint + '/reset') {
        memory.permanentMemory = { text: '', units: 0, updatedAt: Date.now() };
        memory.tasks = memory.tasks.filter(task => task.status === 'paused');
        memory.revision++;
        return route.fulfill({ json: { ok: true, removedTasks: 1, preservedActiveTasks: 1, snapshot: memory } });
      } else if (path === endpoint + '/note') {
        memory.tasks[0].notes = [];
      } else if (path === endpoint + '/tasks/1/dismiss') {
        memory.tasks[0].status = 'cancelled';
      } else return route.fulfill({ status: 404 });
      memory.revision++;
      return route.fulfill({ json: memory });
    });
    const drawer = await openDrawer(page, origin);
    const editor = drawer.locator('[data-memory-permanent]');
    const units = drawer.locator('[data-memory-units]');
    const badge = drawer.locator('[data-memory-badge]');
    const save = drawer.locator('[data-memory-action="savePermanent"]');
    const feedback = drawer.locator('[data-memory-feedback]');
    const tasks = drawer.locator('[data-memory-tasks]');
    await editor.waitFor();
    assert.equal(await badge.innerText(), '3/100 · Tasks 1');
    assert.equal(await editor.inputValue(), 'Keep it short');
    assert.match(await tasks.innerText(), /#2 · Test audio/);
    const studio = page.getByRole('button', { name: 'Commands', exact: true });
    await studio.waitFor();
    await editor.fill('');
    await editor.press('h');
    await editor.press('Enter');
    assert.equal(await editor.inputValue(), 'h\n');
    assert.ok(await studio.isVisible());
    await editor.fill(draft);
    assert.equal(await units.innerText(), '5 / 100');
    await save.click();
    await feedback.filter({ hasText: 'Memory saved.' }).waitFor();
    assert.equal(await badge.innerText(), '5/100 · Tasks 1');
    assert.equal(await page.evaluate(async () => (await window.__live2dVoiceLab.refreshMemory()).permanentMemory.text), draft);
    assert.equal(await editor.inputValue(), draft);

    await editor.fill(overBudget);
    assert.equal(await units.innerText(), '101 / 100');
    await save.click();
    await feedback.filter({ hasText: 'Over budget (101/100)' }).waitFor();
    const notices = new Set();
    for (const lang of locales) {
      await page.evaluate(lang => { document.documentElement.lang = lang; }, lang);
      const notice = await feedback.innerText();
      assert.match(notice, /101\/100/);
      notices.add(notice);
      assert.equal(await editor.inputValue(), overBudget);
    }
    assert.equal(notices.size, 5);
    assert.equal(await page.evaluate(() => window.__live2dVoiceLab.getMemory().permanentMemory.text), draft);
    await page.evaluate(() => { document.documentElement.lang = 'en'; });
    await drawer.locator('[data-memory-action="resetMemory"]').click();
    await feedback.filter({ hasText: 'Tasks removed: 1 · Kept: 1' }).waitFor();
    assert.equal(await editor.inputValue(), '');
    assert.equal(await units.innerText(), '0 / 100');
    assert.equal(await tasks.locator('li').count(), 1);
    assert.match(await tasks.innerText(), /Paused/);
    assert.match(await tasks.innerText(), /\[2\] Check <textures>/);
    assert.doesNotMatch(await tasks.innerText(), /Test audio/);
    await drawer.locator('[data-memory-clear-note]').click();
    await drawer.locator('[data-memory-clear-note]').waitFor({ state: 'detached' });
    assert.doesNotMatch(await tasks.innerText(), /textures/);
    await drawer.locator('[data-memory-dismiss-task]').click();
    await tasks.getByText('Cancelled').waitFor();
    assert.deepEqual(writes.map(({ body: { updateId, ...body } }) => body), [
      { text: draft, baseRevision: 3 }, { text: overBudget, baseRevision: 4 },
      { includePermanent: true, baseRevision: 4 }, { taskId: '1', slot: 2, text: null, baseRevision: 5 },
      { baseRevision: 6 },
    ]);
    assert.ok(writes.every(write => write.method === 'POST' && /^[a-f0-9-]{36}$/.test(write.body.updateId)));
    assert.equal(new Set(writes.map(write => write.body.updateId)).size, writes.length);
  });

browserTest('a missing memory service can recover and a revision conflict keeps the draft beside the latest text',
  async (_, { page, origin }) => {
    const memory = snapshot();
    let available = false;
    await page.route('**/api/voice/memory**', route => {
      if (!available) return route.fulfill({ status: 404 });
      if (route.request().method() === 'GET') return route.fulfill({ json: memory });
      memory.revision++;
      memory.permanentMemory = { text: 'New version', units: 2, updatedAt: Date.now() };
      return route.fulfill({ status: 409, json: { ok: false, error: 'REVISION_CONFLICT' } });
    });
    const drawer = await openDrawer(page, origin);
    assert.equal(await page.evaluate(() => window.__live2dVoiceLab.refreshMemory()), null);
    available = true;
    await drawer.getByRole('button', { name: 'Retry' }).click();
    const editor = drawer.locator('textarea');
    await editor.fill(draft);
    await drawer.getByRole('button', { name: 'Save', exact: true }).click();
    await drawer.locator('[data-memory-feedback]').filter({ hasText: 'Memory changed' }).waitFor();
    assert.equal(await editor.inputValue(), draft);
    assert.match(await drawer.locator('[data-memory-latest]').innerText(), /New version/);
    assert.equal(await page.evaluate(() => window.__live2dVoiceLab.getMemory().revision), 4);
  });

browserTest('socket updates preserve edits and HTTP receipts survive either order of a broadcast and its response',
  async (_, { page, origin }) => {
    const memory = snapshot();
    let socket;
    const broadcast = () => socket.send(JSON.stringify({ type: 'memory:snapshot', memory }));
    await page.routeWebSocket(/\/ws\/voice\?/, ws => {
      socket = ws;
      ws.onMessage(raw => {
        if (typeof raw !== 'string') return;
        const message = JSON.parse(raw);
        if (message.type === 'voice:start') ws.send(JSON.stringify({ type: 'voice:ready', sessionId: 'memory-test' }));
        if (message.action === 'session.close') ws.close();
      });
    });
    await page.route('**/api/voice/memory**', async route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: memory });
      memory.revision++;
      if (request.url().endsWith('/reset')) {
        memory.tasks = memory.tasks.slice(0, 1);
        memory.permanentMemory = { text: '', units: 0, updatedAt: Date.now() };
        broadcast();
        await page.waitForFunction(revision => window.__live2dVoiceLab.getMemory().revision === revision, memory.revision);
        return route.fulfill({ json: memory });
      }
      memory.permanentMemory = { text: request.postDataJSON().text, units: 5, updatedAt: Date.now() };
      return route.fulfill({ json: { ok: true, snapshot: memory } });
    });
    const drawer = await openDrawer(page, origin);
    await page.locator('[data-voice-action="startSession"]').click();
    await page.waitForFunction(() => window.__live2dVoiceLab.getTelemetry().leaseActive);
    const editor = drawer.locator('textarea');
    await editor.fill(draft);
    memory.revision++;
    memory.permanentMemory = { text: 'From voice', units: 2, updatedAt: Date.now() };
    broadcast();
    await drawer.locator('[data-memory-latest]').filter({ hasText: 'From voice' }).waitFor();
    assert.equal(await editor.inputValue(), draft);
    await drawer.locator('[data-memory-action="savePermanent"]').click();
    const feedback = drawer.locator('[data-memory-feedback]');
    await feedback.filter({ hasText: 'Memory saved.' }).waitFor();
    broadcast();
    socket.send(JSON.stringify({ type: 'task:snapshot', task: { taskId: 'sync', status: 'completed', revision: 1 } }));
    await page.waitForFunction(() => window.__live2dVoiceLab.getTelemetry().tasks.some(t => t.taskId === 'sync'));
    assert.equal(await feedback.innerText(), 'Memory saved.');
    await drawer.locator('[data-memory-action="resetMemory"]').click();
    await feedback.filter({ hasText: 'Tasks removed: 1 · Kept: 1' }).waitFor();
    assert.equal(await editor.inputValue(), '');
    await page.evaluate(() => window.__live2dVoiceLab.stopSession());
  });

browserTest('native Pet skips both the drawer and memory requests while a browser Pet can inspect memory',
  async (_, { page, origin }) => {
    let reads = 0;
    await page.route('**/api/voice/memory**', route => {
      reads++;
      return route.fulfill({ json: snapshot() });
    });
    await page.goto(origin + '/__blank');
    const native = await page.evaluate(async () => {
      const { mountVoiceLab } = await import('/scripts/experiments/voice-lab.mjs');
      window.petAPI = {};
      const close = mountVoiceLab(null, undefined, { isDesktopPet: true });
      const mounted = !!document.querySelector('#voice-lab') || !!window.__live2dVoiceLab;
      close();
      return mounted;
    });
    assert.equal(native, false);
    assert.equal(reads, 0);
    await page.goto(origin + '/?mode=pet&voiceLab=1');
    await page.locator('.lab-live > summary').click();
    await page.locator('[data-voice-mode="moss-live"]').click();
    await page.locator('[data-voice-memory] summary').click();
    await page.locator('[data-memory-permanent]').waitFor();
    assert.equal(await page.locator('[data-memory-permanent]').inputValue(), 'Keep it short');
    assert.ok(reads > 0);
  });

browserTest('all Voice Lab locale tables supply the same nonempty labels and placeholders',
  async (_, { page, origin }) => {
    await page.goto(origin + '/__blank');
    const tables = await page.evaluate(async () => {
      const { copy, liveCopy, memoryCopy } = await import('/scripts/experiments/lab-panel.mjs');
      return { copy, liveCopy, memoryCopy };
    });
    for (const [name, table] of Object.entries(tables)) {
      assert.deepEqual(Object.keys(table).sort(), [...locales].sort(), name);
      for (const locale of locales) {
        assert.deepEqual(Object.keys(table[locale]).sort(), Object.keys(table.en).sort(), name + ' ' + locale);
        for (const [key, reference] of Object.entries(table.en)) {
          const value = table[locale][key];
          assert.equal(Array.isArray(value), Array.isArray(reference));
          assert.equal([value].flat().length, [reference].flat().length);
          assert.ok([value].flat().every(label => typeof label === 'string' && label.trim()), key);
          const placeholders = text => (String(text).match(/\{\w+\}/g) ?? []).sort();
          assert.deepEqual(placeholders(value), placeholders(reference), locale + ' ' + key);
        }
      }
    }
  });
