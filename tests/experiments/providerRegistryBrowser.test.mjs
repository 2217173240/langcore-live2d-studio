import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createDuplexSession } from '../../scripts/experiments/duplex-session.mjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('MOSS retires a stopped run before its first audio and distinguishes empty input from silent PCM',
  async (_, { page, origin }) => {
    await page.goto(origin + '/__blank');
    const result = await page.evaluate(async () => {
      const { createVoiceProviderHost } = await import('/scripts/experiments/voice-provider-registry.mjs');
      const ctx = new AudioContext();
      const host = createVoiceProviderHost(ctx, () => true);
      const evidence = [];
      const { adapter } = host.select('moss', { onEvidence: e => evidence.push(e) });
      const send = (action, data) => adapter.event({ action, data });
      const response = run_id => ({ run_id, turn_id: 't' });
      const empty = response('empty'), stopped = response('stopped'), live = response('live');
      try {
        await host.resume();
        send('session_attached', { session_id: 's', memory_scope: 'session', delegation: 'client' });
        send('session.updated');
        send('response.created', empty);
        send('response.audio.started', empty);
        const done = send('response.audio.done', empty);
        adapter.observe();
        send('response.created', live);
        send('response.audio.started', live);
        send('response.created', stopped);
        const stop = send('response.audio.stop', stopped);
        const late = [
          send('response.audio.started', stopped),
          send('response.audio.context', { ...stopped, chunk_id: 'late' }),
          adapter.event(new Uint8Array(9600)),
        ];
        const queued = send('response.audio.context', { ...live, chunk_id: 'silent' }) &&
          adapter.event(new Uint8Array(9600)) && send('response.audio.done', live);
        if (queued) {
          while (adapter.observe().activeGeneration !== null) await new Promise(requestAnimationFrame);
        }
        return { done, stop, late, queued,
          drained: evidence.filter(e => e.kind === 'digital-drained').map(e => e.runId),
          receipts: evidence.filter(e => e.kind === 'receipt-required').map(e => [e.runId, e.type]) };
      } finally {
        host.dispose();
        await ctx.close();
      }
    });
    assert.deepEqual(result, { done: true, stop: true, late: [false, false, false], queued: true,
      drained: ['live'], receipts: [['stopped', 'playback.stopped'], ['live', 'playback.completed']] });
  });

browserTest('one real Studio renderer switches explicit offline provider profiles, preserving rate and old-source isolation', async (t, { page, origin, httpServer }) => {
  // Only Gemini is a real local fixture transport here. The other five adapters
  // consume directly injected documented events, not remote sockets.
  const server = new WebSocketServer({ noServer: true });
  let connections = 0, closed = 0, cancelCommands = 0;
  const upgrade = (req, socket, head) => {
    if (req.url === '/__gemini-fixture') server.handleUpgrade(req, socket, head, ws => server.emit('connection', ws));
  };
  httpServer.on('upgrade', upgrade);
  server.on('connection', ws => {
    connections++;
    ws.on('close',()=>closed++);
    ws.on('message', data => {
      const v = JSON.parse(data.toString());
      const send = x => ws.send(JSON.stringify(x));
      if (v.event_type === 'interaction.create') {
        send({ event_type:'interaction.created', interaction_id:'registry-fixture' });
        send({ event_type:'output.audio.start', stream_id:'s', mime_type:'audio/pcm;rate=24000' });
        const pcm = Buffer.alloc(4800 * 2);
        for (let i=0;i<4800;i++) pcm.writeInt16LE(Math.round(14000*Math.sin(2*Math.PI*240*i/24000)), i*2);
        send({ event_type:'output.audio.append', stream_id:'s', data:pcm.toString('base64') });
      } else if (v.event_type === 'interaction.cancel') { cancelCommands++; send({event_type:'interaction.cancelled'}); }
    });
  });
  const dir=await mkdtemp(join(tmpdir(),'voice-registry-'));
  const file=join(dir,'task.txt');
  await writeFile(file,'independent task result');
  let finishTask;
  const gate=new Promise(resolve=>{finishTask=resolve});
  const taskController=createDuplexSession({avatar:{},runReadOnlyTask:async()=>{await gate; return readFile(file,'utf8')}});
  t.after(async () => {
    httpServer.off('upgrade', upgrade);
    for (const ws of server.clients) ws.terminate();
    server.close();
    finishTask();
    await rm(dir,{recursive:true,force:true});
  });
  await page.goto(origin + '/?mode=manual&char=langcore');
  await page.locator('canvas').first().waitFor();
  await page.mouse.click(4, 4);
  await page.evaluate(async () => {
    const { AgentDriverEngine } = await import('/src/engine/agentDriver.ts');
    const { createVoiceProviderHost, listVoiceProfiles } = await import('/scripts/experiments/voice-provider-registry.mjs');
    const original = AgentDriverEngine.prototype.sample;
    AgentDriverEngine.prototype.sample = function (working, dt) {
      window.actual = this;
      const result = original.call(this, working, dt);
      window.mouth = working.ParamMouthOpenY;
      return result;
    };
    window.openFixture = async () => {
      const host = window.actual.attachDevPcmSource(createVoiceProviderHost);
      await host.resume();
      const fixtures = listVoiceProfiles();
      const seen = [], tasks = [];
      const pcm = rate => {
        const bytes = new Uint8Array(rate / 5 * 2); // 200ms
        const view = new DataView(bytes.buffer);
        for (let i=0;i<bytes.length/2;i++) view.setInt16(i*2, Math.round(14000*Math.sin(2*Math.PI*240*i/rate)), true);
        return bytes;
      };
      const base64 = bytes => btoa(String.fromCharCode(...bytes));
      const e = (type,event_id,extra={}) => ({type,event_id,...extra});
      // Native Haru's Unix stream frames are f32LE at 48k, not WS/base64.
      const haruMessage = (kind,payload) => {
        const body=payload instanceof Uint8Array?payload:new TextEncoder().encode(JSON.stringify(payload));
        const bytes=new Uint8Array(5+body.length);
        bytes[0]=kind; new DataView(bytes.buffer).setUint32(1,body.length,true); bytes.set(body,5);
        return bytes;
      };
      const haruFrame = index => {
        const payload=new Uint8Array(8+6400*4);
        const view=new DataView(payload.buffer);
        view.setUint32(0,index,true); view.setFloat32(4,30,true);
        for(let i=0;i<6400;i++) view.setFloat32(8+i*4,.43*Math.sin(2*Math.PI*240*i/48000),true);
        return haruMessage(0x11,payload);
      };
      let previous;
      function start(id) {
        const profile = fixtures.find(p=>p.id===id);
        const options = id === 'gemini-duplex' ?
          {url: location.origin.replace('http:', 'ws:')+'/__gemini-fixture', durationMs:3000} : {};
        const { adapter:a } = host.select(id, {requiredMode:profile.capabilities.mode,options,onEvidence:v=>seen.push(v),onTask:v=>tasks.push(v)});
        const bytes=pcm(profile.capabilities.output.rate), data=base64(bytes);
        const event = v => { if (!a.event(v)) throw new Error('fixture event rejected: '+JSON.stringify(v).slice(0,100)); };
        if (id==='openai-live') {
          event(e('session.started','s',{session:{id:'live',status:'active'}}));
          event({type:'session.output_audio.delta',delta:data});
          event(e('session.delegation.created','task-accepted',{offset_ms:20,delegation:{id:'d1',type:'delegation',target:'client'}}));
        } else if (id==='qwen-live') {
          event(e('session.created','s',{session:{id:'q'}}));
          event(e('session.updated','u',{session:{id:'q',model:'qwen-audio-4.0-realtime-preview',turn_detection:{type:'duplex'},delegation:{type:'client'}}}));
          event({type:'session.output_audio.delta',delta:data,start_ms:0,end_ms:200});
        } else if (id==='moss') {
          event({action:'session_attached',data:{session_id:'s',memory_scope:'session',delegation:'client'}});
          event({action:'session.updated'});
          event({action:'media.configured',data:{output_audio:{sample_rate:48000,format:'pcm16',channels:1,framing:'s16le'}}});
          const r={run_id:'r',turn_id:'t'};
          event({action:'response.created',data:r});
          event({action:'response.audio.started',data:r});
          event({action:'response.audio.context',data:{...r,chunk_id:'c'}});
          event(bytes);
        } else if(id==='doubao-seed-realtime') {
          event(e('session.created','s',{session:{id:'doubao'}}));
          event(e('response.created','r'));
          event(e('response.output_audio.delta','chunk',{delta:data}));
        } else if(id==='haru-native') {
          event(haruMessage(0x13,{precision:'int8',default_language:'zh'}));
          event(haruMessage(0x10,{sample_rate:48000,frame_samples:6400,step_ms:30}));
          const frame=haruFrame(0);
          event(frame.subarray(0,11)); event(frame.subarray(11));
        }
        return { id, adapter:a, data };
      }
      window.fixture = { host, fixtures, seen, tasks, current:null, start,
        retire() { previous=this.current; this.current=null; return host.retire(); },
        staleTask() {
          if(previous?.id !== 'openai-live') throw Error('need retired Live');
          return previous.adapter.event(e('session.delegation.created','late-task',{offset_ms:30,
            delegation:{id:'d2',type:'delegation',target:'client'}}));
        },
        stale() {
          if (!previous) throw Error('need retired provider');
          if(previous.id==='qwen-live') return previous.adapter.event({type:'session.output_audio.delta',delta:previous.data,start_ms:200,end_ms:400});
          if(previous.id==='doubao-seed-realtime') {
            // Even when a new provider boundary is received, old adapter's
            // retired player cannot regain output in this host.
            previous.adapter.event(e('response.canceled','cancel-ack'));
            previous.adapter.event(e('response.created','r-next'));
            return previous.adapter.event(e('response.output_audio.delta','late',{delta:previous.data}));
          }
          if(previous.id==='haru-native') return previous.adapter.event(haruFrame(1));
          throw Error('Unexpected stale fixture');
        },
      };
    };
  });
  await page.waitForFunction(() => window.actual);
  await page.evaluate(() => window.openFixture());
  const modes = await page.evaluate(() => Object.fromEntries(window.fixture.fixtures.map(x=>[x.id,x.capabilities.mode])));
  assert.deepEqual(modes, {'gemini-duplex':'native-duplex','openai-live':'native-duplex',
    'qwen-live':'native-duplex','moss':'native-duplex','doubao-seed-realtime':'native-duplex','haru-native':'native-duplex'});
  const rejected = await page.evaluate(() => {
    const host=window.fixture.host;
    const errors=[];
    for (const [id,options] of [['unknown',{}],['openai-realtime',{}],['minimax-cascade',{}],
      ['qwen-gateway',{}],['openai-live',{requiredMode:'cascade'}],
      ['gemini-duplex',{options:{url:'wss://example.invalid'}}]]) {
      try { host.select(id,options); errors.push(false); } catch { errors.push(true); }
    }
    return errors;
  });
  assert.deepEqual(rejected,[true,true,true,true,true,true]);
  assert.equal(connections,0);
  const observations=[];
  let acceptedTask;
  // Retired Qwen native adapter cannot resurrect output after selecting MOSS.
  for (const id of ['openai-live','qwen-live','moss','doubao-seed-realtime','haru-native','gemini-duplex']) {
    await page.evaluate(id=>{window.fixture.current=window.fixture.start(id)},id);
    if(id==='qwen-live') {
      // A previously accepted application task keeps executing independently;
      // new proposals from a retired voice connection are not accepted.
      assert.equal(await page.evaluate(()=>window.fixture.staleTask()),true);
      assert.equal(await page.evaluate(()=>window.fixture.tasks.length),1);
      finishTask();
      assert.deepEqual(await acceptedTask.done,{accepted:true,result:'independent task result'});
    }
    if(['moss','haru-native','gemini-duplex'].includes(id)) assert.equal(await page.evaluate(()=>window.fixture.stale()),false);
    await page.waitForFunction(()=>window.fixture.host.observe().output?.rms>0.05 && window.mouth>0.05);
    const playing=await page.evaluate(()=>({ ...window.fixture.host.observe(), mouth:window.mouth }));
    assert.equal(playing.id,id);
    assert.equal(playing.output.sampleRate,['moss','haru-native'].includes(id)?48000:24000);
    assert.ok(Math.abs(playing.output.nextStart-playing.output.clock)<0.3);
    if(id==='openai-live') {
      assert.equal(await page.evaluate(()=>window.fixture.tasks.length),1);
      acceptedTask=taskController.startTask({fixture:'accepted'});
    }
    const cut=await page.evaluate(()=>window.fixture.retire());
    assert.equal(cut.queuedNodes,0);
    assert.equal(cut.terminal.kind,'cut');
    await page.waitForFunction(()=>window.fixture.host.observe().output?.rms<0.001 && window.mouth<0.001);
    const silent=await page.evaluate(()=>({ ...window.fixture.host.observe(), mouth:window.mouth }));
    observations.push({id,playing,cut,silent});
  }
  assert.equal(connections,1);
  for(let i=0;i<100&&closed<1;i++) await wait(10);
  assert.equal(cancelCommands,1);
  assert.equal(closed,1);
  await page.evaluate(()=>window.fixture.host.dispose());
  console.log('Offline provider registry digital observations:',JSON.stringify(observations));
}, {timeout:60000});
