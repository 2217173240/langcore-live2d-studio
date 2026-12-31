// SPDX-License-Identifier: AGPL-3.0-only
// Real private /pet + admin-server + Brain + stdio. Only model peers,
// permission decisions and microphone signal are synthetic.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { chromium } from 'playwright-core';
import { buildPet, mcpEntry } from './build.mjs';
import { record } from './record.mjs';
import { startFixture } from './fixture.mjs';

assert(process.argv[2], 'Usage: node scripts/cpmo/verify.mjs /path/to/pinned-host');
const host = resolve(process.argv[2]);
const web = 46792, driver = 46793;
const build = await buildPet(host, driver, true);
const out = mkdtempSync(join(tmpdir(), 'private-yuhe-'));
console.log('Private evaluation:',out);
let browser, page, fixture;
try {
  fixture = await startFixture(host, mcpEntry(web, driver), web, build.webDist);
  const { proof } = fixture;
  const origin = 'http://127.0.0.1:' + fixture.port;
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/bin/chromium', headless:true,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream','--mute-audio'],
  });
  page = await browser.newPage({ viewport:{width:430,height:720} });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') console.warn(m.text().slice(0,160)); });
  // Probe idle KWS availability without requesting or feeding a second mic.
  const wake = new WebSocket('ws://127.0.0.1:' + web + '/ws/perception',{ origin });
  const ready = JSON.parse((await once(wake,'message',{signal:AbortSignal.timeout(5000)}))[0]);
  wake.close();
  assert.equal(ready.type, 'perception.ready');
  assert.equal(ready.armed, false);
  assert(['kws_not_running','unavailable'].includes(ready.reason));
  let audioFrames = 0, bodyLinks = 0, contacts = 0, management = 0;
  let interruptAck;
  const interactionInput = new Set();
  const phases = new Set(), results = new Set(), receipts = new Set();
  let sawPermission = false;
  page.on('websocket', ws => {
    const path = new URL(ws.url()).pathname;
    if (path === '/ws') management++;
    if (path === '/ws/interaction') {
      ws.on('framereceived', ({payload}) => {
        const frame = JSON.parse(String(payload));
        if (frame.type === 'audio.out') audioFrames++;
        // A frame sent before the local cut may still be in flight. Count
        // server output at its ordered boundary on this same socket.
        if (frame.type === 'session.state' && frame.interrupted === true) {
          interruptAck ??= { turn: frame.interruptedTurn, delivered: audioFrames };
        }
      });
      ws.on('framesent', ({payload}) => {
        if (typeof payload === 'string') interactionInput.add(JSON.parse(payload).type);
      });
    }
    if (path !== '/ws/agent-driver') return;
    ws.on('framesent', ({payload}) => {
      const frame = JSON.parse(String(payload));
      if (frame.type === 'hello') bodyLinks++;
      if (frame.type === 'event') receipts.add(frame.requestId + ':' + frame.event);
      const data = frame.observation?.data;
      if (data?.kind === 'contact') contacts++;
      if (data?.key === 'floor') phases.add(data.value.phase);
      if (data?.key === 'action') {
        if (data.value.pendingPermission) sawPermission = true;
        if (data.value.result) results.add(data.value.result);
      }
    });
  });
  await page.addInitScript(() => {
    window.inputs = 0;
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true, value:async () => {
      window.inputs++;
      const context = new AudioContext();
      const destination = context.createMediaStreamDestination();
      destination.stream.getAudioTracks()[0].addEventListener('ended', () => context.close());
      return destination.stream;
    }});
  });
  await page.route('**/*',route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  const command = name => page.evaluate(c => window.__cpmPet.onCommand(c), name);
  async function api(path, values) {
    const res = await page.request.fetch(origin+'/api/v1'+path,{method:values?'POST':'GET',data:values});
    const response = await res.json();
    assert(res.ok() && response.code === 0, path+' '+res.status());
    return response.data;
  }
  async function until(label, check, timeout = 45000) {
    const end = Date.now()+timeout;
    while (Date.now() < end) {
      if (proof.error) throw Error(proof.error);
      const value = await check();
      if (value) return value;
      await wait(60);
    }
    throw Error('Timeout: '+label);
  }
  const state = () => page.evaluate(() => window.inspectBody?.());
  const see = (label, fn) => until(label, async () => {
    const s = await state();
    return s && fn(s) && s;
  });
  const status = async id => (await api('/tasks/'+id)).status;
  const terminal = (id, expected) => until(expected, async () => (await status(id)) === expected);
  await page.goto(origin+'/pet');
  // Enter through the standard browser fallback to the desktop menu.
  await page.locator('.orb-target').click({button:'right'});
  await page.getByRole('menuitem', {name:/^(角色|Character)/}).click();
  await page.getByRole('menuitemradio', {name:/Yuhe-chan/}).press('Enter');
  const first = await see('Banana loaded', s => s.ready && s.role === 'langcore');
  await until('MCP ready', () => bodyLinks);
  const rect = await page.locator('.pet-canvas-wrap canvas').first().boundingBox();
  const x = rect.x + rect.width*.5, y = rect.y + rect.height*.5;
  console.log('Loaded', first.extent, rect);
  await page.screenshot({path:join(out,'idle.png')});
  const stopRecording = process.argv.includes('--record') ? await record(page,out) : null;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+50,y-35,{steps:3});
  await page.mouse.up();
  await wait(500);
  assert.equal(contacts,0);
  assert.equal(proof.connections,0);
  const background = await fixture.submit('background');
  await until('background started', () => proof.backgroundStarted);
  await see('real /ws task', s => s.body.running === 1);
  await page.mouse.click(x,y,{delay:80});
  await until('tap', () => contacts === 1);
  await wait(100);
  const body = await fixture.submit('body');
  await see('PCM before Brain action', s => s.playout?.playing && s.rms>.02 && s.mouth>.01 && s.body.running>=2);
  await until('first Brain observation', () => proof.expressionId);
  await page.mouse.move(x+95,y-65);
  await see('pointer yielded', s => !s.yielding);
  fixture.allowGesture();
  await until('Brain invoked gesture', () => proof.gesture);
  console.log('Agent received', proof.observations.map(o=>o.data.key||o.data.kind));
  assert((await api('/delegations/'+body+'/send',{message:'replace gesture'})).sent);
  // A slow renderer can see a short audio gap between chunks. Require all
  // channels to be active in the very same sampled frame.
  const concurrent = await see('both channels during playout', s =>
    s.driver.gestureActive && s.driver.performanceActive && s.focused &&
    s.body.playing && s.playout?.playing && s.playout.playedMs > 0 && s.body.running >= 2);
  assert.equal(concurrent.driver.ownsOutput,false);
  assert.equal(proof.gesture.recipients[0].audio,'none');
  const playing = await see('actual playout', s => s.playout?.playing && s.rms>.02 && s.mouth>.01 && s.params.ParamMouthOpenY>.01 && s.body.running>=2);
  console.log('Playback',playing.rms,playing.mouth,playing.playout,playing.body);

  await page.mouse.move(x-95,y-70);
  await see('physical gaze', s => !s.focused && s.viewRev > concurrent.viewRev);
  await see('still speaking',s => s.body.playing && s.status==='speaking' && s.rms>.01);
  await command('interrupt');
  await until('control:interrupt', () => proof.audioAtInterrupt !== null);
  const cut = await see('cut', s => s.playout?.cut && !s.body.playing && !s.mouth && !s.params.ParamMouthOpenY && s.rms<.01);
  assert(cut.driver.gestureActive, 'Speech cut must leave the gesture alone');
  fixture.finishBody();
  const { turn, delivered } = await until('server interrupt acknowledgement', () => interruptAck);
  assert(Number.isSafeInteger(turn));
  assert.equal(turn, playing.playout.turn);
  assert(delivered <= proof.audioAtInterrupt, 'Server sent more audio frames than the peer before the cut');
  await until('operation receipts', () => proof.operation);
  await terminal(body,'done');
  assert(proof.corrected && proof.focus.accepted);
  assert(proof.permissions.length>=12);
  console.log('Renderer receipts', [...receipts]);
  await until('interrupted and replaced receipts', () =>
    receipts.has('initial-gesture:interrupted') && receipts.has('corrected-gesture:done'), 4000);
  assert.deepEqual(proof.operation.recipients.map(r=>r.status),['done']);
  assert.deepEqual(proof.expressionOperation.recipients.map(r=>r.status),['done']);
  const tap = proof.observations.find(o => o.data.kind === 'contact');
  assert(tap?.silent && tap.data.region && tap.data.dtMs > 0 && tap.data.uv.length === 2);
  assert(proof.observations.some(o => o.silent && o.data.key === 'feedback' && o.data.value === 'tap'));
  assert(proof.coGaze && proof.coGaze.silent);
  await until('late O5 audio', () => fixture.audioCount() > proof.audioAtInterrupt);
  await wait(450);
  assert.equal(audioFrames,delivered);
  const afterLateAudio = await state();
  assert.deepEqual(afterLateAudio.playout,cut.playout, 'In-flight audio must not restart the player');
  assert.equal(afterLateAudio.mouth,0);
  assert.equal(afterLateAudio.params.ParamMouthOpenY,0);
  assert(afterLateAudio.rms < .01);
  assert.equal(await status(background),'running');
  console.log('Cut',cut.playout,cut.body);
  // Negative wire test. The real ledger is still terminal.
  await see('work remaining', s => s.body.running === 1);
  fixture.injectLateRunning(body);
  await wait(350);
  assert.equal((await state()).body.running, 1);
  const cancel = await fixture.submit('cancel');
  await until('task executing',()=>proof.cancelStarted);
  assert((await api('/delegations/'+cancel+'/stop',{})).stopped);
  await terminal(cancel,'cancelled');
  await until('in-flight request aborted',()=>proof.aborted);
  assert.equal(await status(background),'running');
  const failure = await fixture.submit('failure');
  await terminal(failure,'failed');
  await until('failed body receipt',()=>results.has('failed'));
  // Lose the terminal /ws event. The host reconnect must reconcile from /tasks
  // without replacing the still-active interaction or replaying its audio.
  fixture.dropManagement();
  fixture.finishBackground();
  await terminal(background,'done');
  await until('admin reconnect', () => management >= 2);
  const recovered = await see('recovered terminal', s => !s.body.running && s.active && s.body.result==='done');
  assert(phases.has('interrupted') && phases.has('playing'));
  assert(sawPermission && results.has('done') && results.has('cancelled'));
  assert.equal(proof.peakClients,1);
  assert.equal(proof.connections,1);
  assert.equal(await page.evaluate(()=>window.inputs),1);
  await command('toggle-conversation');
  await see('session teardown',s=>s.connected==='idle');
  if (stopRecording) { await wait(600); await stopRecording(); }
  await command('role:nova');
  await page.waitForFunction(()=> !window.inspectBody);
  await command('role:langcore');
  await see('role reinstalled',s=>s.ready && s.role==='langcore' && s.viewRev>first.viewRev && !s.mouth);
  await until('new driver',()=>bodyLinks===2);
  await command('toggle-conversation');
  const replay = await see('new session speaking', s => s.playout?.playing && s.rms>.01 && s.mouth>.01);
  assert(replay.playout.generation>cut.playout.generation);
  await see('natural drain',s=>s.active && !s.body.playing && !s.playout?.cut && !s.mouth);
  await command('toggle-conversation');
  await see('final idle',s=>s.connected==='idle' && !s.active);
  assert.equal(proof.connections,2);
  assert.equal(proof.peakClients,1);
  assert.equal(await page.evaluate(()=>window.inputs),2);

  // A missed terminal event must also recover if the first snapshot fails.
  // Keep the reconnected socket open and issue no more task updates.
  const retryJob = await fixture.submit('cancel');
  await see('retry job running', s => s.body.running === 1);
  const beforeReconnect = management;
  let snapshots = 0;
  await page.route(origin+'/api/v1/tasks', route => {
    if (management > beforeReconnect && ++snapshots === 1) {
      return route.fulfill({ status:503, json:{ code:503, msg:'Temporary snapshot failure' } });
    }
    return route.continue();
  });
  fixture.dropManagement();
  assert((await api('/delegations/'+retryJob+'/stop',{})).stopped);
  await terminal(retryJob,'cancelled');
  await until('failed reconnect snapshot', () => snapshots > 0);
  await see('retried terminal', s => !s.body.running && s.body.result === 'cancelled');
  assert.equal(management,beforeReconnect+1);
  assert(snapshots >= 2, 'Expected a retry on the same connection');
  assert(interactionInput.has('control'));
  assert(!interactionInput.has('text.input') && !interactionInput.has('card.event'),
    'A body observation must not impersonate typed speech or a card action');
  assert(!proof.error && !errors.length, errors.join(' / '));
  const summary = {
    role:first.role, real:'CPM-o startServer + Brain, MCP, /pet, PcmPlayer and Banana',
    synthetic:'model endpoints, microphone input, one-time permissions',
    management, discovered:proof.tools.length, wake:ready.reason, sessions:proof.connections, peak:proof.peakClients, links:bodyLinks, permissions:proof.permissions.length,
    observed:[...new Set([...proof.observations,proof.coGaze].map(o=>o.data.key||o.data.kind))], phases:[...phases],
    expression:proof.expressionId, corrected:proof.corrected, recovered:recovered.body.result,
    aborted:proof.aborted, unrelated:await status(background), results:[...results],
    playing:{rms:playing.rms,mouth:playing.params.ParamMouthOpenY,clock:playing.playout}, cut:{rms:cut.rms,mouth:cut.params.ParamMouthOpenY,clock:cut.playout},
    staleDropped:true, errors,
    roleMenu:true, inputs:await page.evaluate(()=>window.inputs), dragContacts:0,
    concurrent:{ running:concurrent.body.running, gesture:concurrent.driver.gestureActive,
      expression:concurrent.driver.performanceActive, focused:concurrent.focused, playing:concurrent.body.playing },
    expressionReceipt:proof.expressionOperation.recipients[0].status,
    gestureReceipt:proof.stopped.recipients[0].status, replacementReceipt:proof.operation.recipients[0].status,
    naturalDrain:true, physicalInputYield:true, reconnectSnapshots:snapshots,
  };
  console.log('PASS',JSON.stringify(summary));
  writeFileSync(join(out,'results.json'),JSON.stringify(summary,null,2));
} catch (e) {
  if (page) {
    console.error(await page.evaluate(()=>window.inspectBody?.()).catch(()=>null));
    await page.screenshot({path:join(out,'failure.png')}).catch(()=>{});
  }
  console.error(fixture?.proof);
  throw e;
} finally {
  await browser?.close();
  await fixture?.close();
  if (build.dir) rmSync(build.dir,{recursive:true,force:true});
}
