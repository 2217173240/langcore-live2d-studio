import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createDuplexSession } from '../../scripts/experiments/duplex-session.mjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('one real Studio renderer switches explicit offline provider profiles, preserving rate and old-source isolation', async (t, { page, origin, httpServer }) => {
  // Only Gemini is a real local fixture transport here. The other adapters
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
      let previous;
      function start(id) {
        const profile = fixtures.find(p=>p.id===id);
        const options = id === 'minimax-cascade' ? {pcm16leVerified:true} : id === 'gemini-duplex' ?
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
        } else if (id==='openai-realtime') {
          event(e('session.created','s',{session:{id:'rt'}}));
          event(e('session.updated','u',{session:{id:'rt'}}));
          event(e('response.created','r',{response:{id:'r'}}));
          event(e('response.output_audio.delta','d',{response_id:'r',item_id:'i',output_index:0,content_index:0,delta:data}));
        } else if (id==='qwen-gateway') {
          if (!a.status({state:'ready',event:{connection:{lease_generation:1}}})) throw Error('GCP not ready');
          event({type:'response.started',responseId:'r'});
          event({type:'audio.delta',responseId:'r',sampleRate:24000,audio:data});
        } else if (id==='moss') {
          event({action:'session_attached',data:{session_id:'s',memory_scope:'session',delegation:'client'}});
          event({action:'session.updated'});
          event({action:'media.configured',data:{output_audio:{sample_rate:48000,format:'pcm16',channels:1,framing:'s16le'}}});
          const r={run_id:'r',turn_id:'t'};
          event({action:'response.created',data:r});
          event({action:'response.audio.started',data:r});
          event({action:'response.audio.context',data:{...r,chunk_id:'c'}});
          event(bytes);
        } else if(id==='minimax-cascade') {
          event({event:'connected_success'});
          event({event:'task_started'});
          event({event:'task_continued',data:{audio:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')},
            extra_info:{audio_sample_rate:24000,audio_format:'pcm',audio_channel:1}});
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
          if (!previous || previous.id!=='openai-realtime') return null;
          // Old response-capable adapter may admit a fresh descriptor; its
          // retired player cannot begin or append for the new profile.
          const a=previous.adapter;
          a.event(e('response.created','stale-response',{response:{id:'new-on-old'}}));
          return a.event(e('response.output_audio.delta','stale-delta',{response_id:'new-on-old',item_id:'i',
            output_index:0,content_index:0,delta:previous.data}));
        },
      };
    };
  });
  await page.waitForFunction(() => window.actual);
  await page.evaluate(() => window.openFixture());
  const modes = await page.evaluate(() => Object.fromEntries(window.fixture.fixtures.map(x=>[x.id,x.capabilities.mode])));
  assert.deepEqual(modes, {'qwen-gateway':'gateway-mediates-model','gemini-duplex':'native-duplex',
    'openai-live':'native-duplex','openai-realtime':'realtime-turn','qwen-live':'native-duplex',
    'moss':'native-duplex','minimax-cascade':'cascade'});
  const rejected = await page.evaluate(() => {
    const host=window.fixture.host;
    const errors=[];
    for (const [id,options] of [['unknown',{}],['openai-realtime',{requiredMode:'native-duplex'}],
      ['minimax-cascade',{requiredMode:'native-duplex',options:{pcm16leVerified:true}}],
      ['minimax-cascade',{}],['gemini-duplex',{options:{url:'wss://example.invalid'}}]]) {
      try { host.select(id,options); errors.push(false); } catch { errors.push(true); }
    }
    return errors;
  });
  assert.deepEqual(rejected,[true,true,true,true,true]);
  assert.equal(connections,0);
  const observations=[];
  let acceptedTask;
  // Realtime retired directly before MOSS verifies stale response-capable
  // adapter cannot resurrect output even after new native48k source selected.
  for (const id of ['openai-live','qwen-live','qwen-gateway','openai-realtime','moss','minimax-cascade','gemini-duplex']) {
    await page.evaluate(id=>{window.fixture.current=window.fixture.start(id)},id);
    if(id==='qwen-live') {
      // A previously accepted application task keeps executing independently;
      // new proposals from a retired voice connection are not accepted.
      assert.equal(await page.evaluate(()=>window.fixture.staleTask()),true);
      assert.equal(await page.evaluate(()=>window.fixture.tasks.length),1);
      finishTask();
      assert.deepEqual(await acceptedTask.done,{accepted:true,result:'independent task result'});
    }
    if(id==='moss') assert.equal(await page.evaluate(()=>window.fixture.stale()),false);
    await page.waitForFunction(()=>window.fixture.host.observe().output?.rms>0.05 && window.mouth>0.05);
    const playing=await page.evaluate(()=>({ ...window.fixture.host.observe(), mouth:window.mouth }));
    assert.equal(playing.id,id);
    assert.equal(playing.output.sampleRate,id==='moss'?48000:24000);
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
