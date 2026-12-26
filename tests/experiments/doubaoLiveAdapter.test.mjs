import test from 'node:test';
import assert from 'node:assert/strict';
import { createDoubaoLivePcmAdapter, doubaoLiveStart, doubaoLiveCancel, doubaoLiveToolResults, DOUBAO_LIVE_CAPABILITIES }
  from '../../scripts/experiments/doubao-live-pcm-adapter.mjs';

const pcm = Buffer.alloc(960).toString('base64'); // raw 24k PCM16LE, 20ms
const e = (type, event_id, extra = {}) => ({ type, event_id, ...extra });
function harness() {
  const log = [], evidence = [], tasks = [];
  let activeGeneration = null, terminal = null;
  const player = {
    sampleRate: 24000,
    begin(g) { log.push(['begin',g]); activeGeneration=g; return true; },
    append(g,s,p) { assert.equal(g,activeGeneration); assert.equal(p.length,480); log.push(['append',g,s]); return true; },
    end(g) { log.push(['end',g]); return true; },
    cancel() { log.push(['cancel',activeGeneration]); terminal=activeGeneration===null?null:{generation:activeGeneration,kind:'cut'};
      activeGeneration=null; return terminal; },
    observe() { return {activeGeneration,terminal,queuedNodes:activeGeneration?1:0,rms:0.1}; },
    drain() { terminal={generation:activeGeneration,kind:'drained'}; activeGeneration=null; }
  };
  const a=createDoubaoLivePcmAdapter({player,onTask:t=>tasks.push(t),onEvidence:v=>evidence.push(v)});
  const ready=()=>a.event(e('session.created','s',{session:{id:'s1'}}));
  return {a,log,evidence,tasks,ready,player};
}
test('Doubao explicit native startup requests pcm_s16le output, not PCM32', () => {
  assert.throws(()=>doubaoLiveStart());
  const start=doubaoLiveStart({voice:'zh_female_vv_jupiter_bigtts'});
  assert.equal(start.type,'session.create');
  assert.equal(start.session.model,'1.3.0.0');
  assert.deepEqual(start.session.audio.input.format,{type:'pcm',rate:16000});
  assert.deepEqual(start.session.audio.output.format,{type:'pcm_s16le',rate:24000});
  assert.equal(DOUBAO_LIVE_CAPABILITIES.mode,'native-duplex');
  assert.deepEqual(doubaoLiveCancel(),{type:'response.cancel'});
});
test('provider speaking state, not ASR, starts/interrupts anonymous PCM; real cancellation gates stale deltas', () => {
  const {a,ready,log,evidence}=harness();
  const chunk={type:'response.output_audio.delta',delta:pcm};
  assert(!a.event(chunk)); assert(ready()); assert(!a.event(chunk));
  assert(a.event(e('response.created','r1')));
  assert(a.event(chunk)); assert(a.event(chunk)); // identical payload, no identity
  assert(a.event(e('conversation.item.input_audio_transcription.started','asr1')));
  assert(a.event(e('conversation.item.input_audio_transcription.completed','asr2')));
  assert(!log.some(x=>x[0]==='cancel'));
  assert(a.event(e('response.canceled','cancel1')));
  assert(!a.event(chunk)); assert(!a.event(e('response.created','r1'))); // replay event
  assert(a.event(e('response.created','r2')));
  assert(a.event(chunk));
  assert.deepEqual(log,[['begin',1],['append',1,0],['append',1,1],['cancel',1],['begin',2],['append',2,0]]);
  assert(evidence.some(x=>x.kind==='provider-boundary'&&x.type==='response.canceled'));
});
test('explicit local cut requires provider boundary, cannot wake old output by ASR or guessed new burst', () => {
  const {a,ready,log}=harness(); ready();
  assert(a.event(e('response.created','r1')));
  const chunk={type:'response.output_audio.delta',delta:pcm};
  assert(a.event(chunk)); a.hardCut(); assert(a.outputGated);
  assert(!a.event(chunk)); assert(!a.event(e('response.created','r-early')));
  assert(a.event(e('conversation.item.input_audio_transcription.completed','asr')));
  assert(a.outputGated);
  assert(a.event(e('response.canceled','cancel-ack'))); assert(!a.outputGated);
  assert(!a.event(chunk)); assert(a.event(e('response.created','r2'))); assert(a.event(chunk));
  assert.deepEqual(log.filter(x=>x[0]==='append'),[['append',1,0],['append',2,0]]);
});
test('native provider done is not digital playback receipt; sealed generation must actually drain', () => {
  const {a,ready,evidence,player}=harness(); ready();
  assert(a.event(e('response.created','r1')));
  assert(a.event(e('response.output_audio.delta','a1',{delta:pcm})));
  assert(a.event(e('response.output_audio.done','a-done'))); assert(a.event(e('response.done','r-done')));
  assert(!evidence.some(x=>x.kind==='digital-drain'));
  player.drain(); a.observe();
  assert(evidence.some(x=>x.kind==='digital-drain'));
  assert(a.event(e('response.created','r2')));
  assert(!a.event(e('response.output_audio.delta','bad',{delta:'AA=='}))); assert(a.outputGated);
  assert(!a.event(e('response.output_audio.delta','late',{delta:pcm})));
});
test('batch tool projection is not native background delegation or implicit execution', () => {
  const {a,ready,tasks}=harness(); ready();
  const batch=e('response.function_call_arguments.done','fc',{items:[
    {call_id:'a',name:'lookup',arguments:'{}'},{call_id:'b',name:'lookup2',arguments:'{"q":1}'}
  ]});
  assert(a.event(batch)); assert(!a.event(batch)); assert(!a.event({...batch,event_id:'fc2'}));
  assert.equal(tasks.length,1); assert.equal(tasks[0].kind,'function-call-batch');
  assert.deepEqual(tasks[0].calls,[{callId:'a',name:'lookup',arguments:'{}'},{callId:'b',name:'lookup2',arguments:'{"q":1}'}]);
  assert.throws(()=>doubaoLiveToolResults([{callId:'a',output:'x'},{callId:'a',output:'x'}]));
  assert.deepEqual(doubaoLiveToolResults([{callId:'a',output:'x'},{callId:'b',output:'y'}]),{
    type:'conversation.item.create',items:[
      {call_id:'a',role:'tool',content:[{type:'input_text',text:'x'}]},
      {call_id:'b',role:'tool',content:[{type:'input_text',text:'y'}]}
    ]
  });
});
