import test from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiLivePcmAdapter, openAiLiveStart, openAiLiveContext } from '../../scripts/experiments/openai-live-pcm-adapter.mjs';
import { createOpenAiRealtimePcmAdapter, openAiRealtimeConfig, openAiRealtimeInterrupt } from '../../scripts/experiments/openai-realtime-pcm-adapter.mjs';
import { createQwenLivePcmAdapter, qwenLiveConfig, qwenLiveContext, qwenLiveToolResult } from '../../scripts/experiments/qwen-live-pcm-adapter.mjs';
const pcm = Buffer.alloc(960).toString('base64'); // 20 ms @ 24 kHz
function harness(factory) {
  const log = [], tasks = [], evidence = [];
  let activeGeneration = null, terminal = null, sealed = false;
  const player = {
    sampleRate: 24000,
    begin(g) { log.push(['begin',g]); activeGeneration = g; sealed = false; return true; },
    append(g,s,v) { assert.equal(g,activeGeneration); assert.equal(v.length,480); log.push(['append',g,s]); return !sealed; },
    end(g) { log.push(['end',g]); sealed = true; return true; },
    cancel() { log.push(['cancel',activeGeneration]); terminal = activeGeneration === null ? null :
      { generation: activeGeneration, kind: 'cut' }; activeGeneration = null; return terminal; },
    observe() { return { activeGeneration, terminal, queuedNodes: activeGeneration ? 1 : 0, rms: 0.1 }; },
    drain() { terminal = { generation: activeGeneration, kind: 'drained' }; activeGeneration = null; },
  };
  return { a: factory({player,onTask: t => tasks.push(t),onEvidence: e => evidence.push(e)}), player, log, tasks, evidence };
}
const e = (type, event_id, extra = {}) => ({ type, event_id, ...extra });
const liveReady = a => a.event(e('session.started','start',{ session:{id:'live_123',status:'active'} }));
const qwenReady = a => {
  assert(a.event(e('session.created','created',{session:{id:'qwen_1',model:'default',turn_detection:{type:'server_vad'}}})));
  assert(!a.event({type:'session.output_audio.delta',delta:pcm,start_ms:0,end_ms:20}));
  assert(a.event(e('session.updated','updated',{ session:{id:'qwen_1',model:'qwen-audio-4.0-realtime-preview',
    turn_detection:{type:'duplex'},delegation:{type:'client'}} })));
};
const realtimeReady = a => {
  assert(a.event(e('session.created','start',{session:{id:'rt_1'}})));
  assert(a.event(e('session.updated','updated',{session:{id:'rt_1'}})));
};

test('GPT-Live anonymous continuous PCM has no response/turn identity; identical silence is not duplicate', () => {
  const { a, log, tasks, evidence } = harness(createOpenAiLivePcmAdapter);
  assert(!a.event({type:'session.output_audio.delta',delta:pcm}));
  assert(liveReady(a));
  const chunk = {type:'session.output_audio.delta',delta:pcm};
  assert(a.event(chunk)); assert(a.event(chunk));
  assert.deepEqual(log, [['begin',1],['append',1,0],['append',1,1]]);
  const task = e('session.delegation.created','d1',{offset_ms:25,delegation:{id:'del_1',type:'delegation',target:'client'}});
  assert(a.event(task)); assert(!a.event(task));
  assert.equal(tasks[0].delegationId,'del_1'); assert(!('summary' in tasks[0]));
  a.hardCut();
  assert(!a.event(chunk)); assert(!a.event(e('session.started','other',{session:{id:'live_2'}})));
  assert(a.event(e('session.delegation.created','d2',{offset_ms:30,delegation:{id:'del_2',type:'delegation',target:'client'}})));
  assert.equal(tasks.length,2);
  assert(a.event(e('session.commentary.appended','ack',{client_event_id:'c1',start_ms:30,end_ms:30})));
  assert(evidence.some(x => x.kind === 'context-ack' && x.clientEventId === 'c1'));
  assert(!evidence.some(x => x.kind === 'digital-drain'));
  assert(a.event(e('session.closed','closed',{session:{id:'live_123',status:'active'}})));
  assert(!a.event(task)); assert(!a.ready);
});
test('GPT-Live startup and context fixture use distinct documented wire fields', () => {
  assert.equal(openAiLiveStart().session.model,'gpt-live-1.2');
  assert.deepEqual(openAiLiveStart().session.audio.format,{type:'audio/pcm',rate:24000});
  assert.deepEqual(openAiLiveContext({kind:'thinking',content:'checking',delegationId:'del_a',eventId:'c'}),
    {type:'session.thinking.append',content:'checking',delegation_id:'del_a',event_id:'c'});
  const {a} = harness(createOpenAiLivePcmAdapter); liveReady(a);
  assert(!a.event({type:'session.output_audio.delta',delta:'A==='})); assert(a.outputGated);
  assert(!a.event({type:'session.output_audio.delta',delta:pcm}));
});
test('Qwen two-step native session, timed anonymous audio, revised delegation and frontend tool', () => {
  const {a, log, tasks} = harness(createQwenLivePcmAdapter); qwenReady(a);
  const chunk = {type:'session.output_audio.delta',delta:pcm,start_ms:0,end_ms:20};
  assert(a.event(chunk)); assert(a.event({...chunk,start_ms:20,end_ms:40}));
  assert(!a.event({...chunk,event_id:'replayed'}, {replayed:true}));
  const d = e('session.delegation.created','d1',{delegation_id:'task1',offset_ms:22,summary:'查询',context:{summary:'',messages:[]}});
  assert(a.event(d)); assert(!a.event(d)); assert(a.event({...d,event_id:'d2',summary:'更新'}));
  assert.equal(tasks.length,2); assert.equal(tasks[1].delegationId,'task1');
  assert(a.event(e('session.event','tool',{event:{type:'response.output_item.added',
    item:{type:'function_call',status:'completed',call_id:'c',name:'lookup',arguments:'{}'}}})));
  assert.equal(tasks[2].kind,'frontend-tool');
  assert(!a.event(e('response.event','backend',{event:{type:'response.output_item.added',
    item:{type:'function_call',status:'completed',call_id:'c',name:'lookup',arguments:'{}'}}})));
  a.hardCut('stop'); assert(!a.event(chunk)); assert(a.event({...d,event_id:'d3'}));
  assert.equal(log.filter(x=>x[0]==='append').length,2);
});
test('Qwen ambiguous model configuration requires both selectors explicitly; task commands differ', () => {
  assert.throws(()=>qwenLiveConfig({serviceModel:'qwen-audio-3.1-live'}));
  const config=qwenLiveConfig({serviceModel:'qwen-audio-3.1-live',frontendModel:'qwen-audio-4.0-realtime-preview'});
  assert.equal(config.serviceModel,'qwen-audio-3.1-live'); assert.equal(config.update.session.model,'qwen-audio-4.0-realtime-preview');
  assert.throws(()=>qwenLiveContext({kind:'commentary',content:'x'}));
  assert.deepEqual(qwenLiveContext({kind:'instruction',content:'x',delegationId:'d'}),
    {type:'session.instruction.append',content:'x',delegation_id:'d'});
  assert.deepEqual(qwenLiveToolResult('c','{}'),{type:'session.item.create',item:{type:'function_call_output',call_id:'c',output:'{}'}});
  const {a}=harness(createQwenLivePcmAdapter); qwenReady(a);
  assert(!a.event({type:'session.output_audio.delta',delta:pcm,start_ms:20,end_ms:10}));
  assert(a.outputGated); assert(!a.event({type:'session.output_audio.delta',delta:pcm,start_ms:30,end_ms:50}));
});
test('Realtime real response ID gates stale audio after hard-cut and retains independent task lane', () => {
  const {a, log, tasks, evidence, player}=harness(createOpenAiRealtimePcmAdapter); realtimeReady(a);
  const start = (id,eventId) => e('response.created',eventId,{response:{id}});
  const chunk = (id,eventId) => e('response.output_audio.delta',eventId,{response_id:id,item_id:'item1',
    output_index:0,content_index:0,delta:pcm});
  assert(a.event(start('r1','r1-start'))); assert(a.event(chunk('r1','chunk1')));
  assert(!a.event(chunk('r1','chunk1')));
  assert(a.event(e('input_audio_buffer.speech_started','vad',{item_id:'input1'})));
  assert(!log.some(x=>x[0]==='cancel')); // VAD advisory
  a.hardCut();
  assert(!a.event(chunk('r1','stale')));
  assert(!a.event(start('r1','old-restart')));
  assert(a.event(start('r2','r2-start'))); assert(a.event(chunk('r2','chunk2')));
  const item={type:'function_call',status:'completed',call_id:'call1',name:'lookup',arguments:'{}'};
  assert(!a.event(e('response.function_call_arguments.done','args',{response_id:'r1',call_id:'call1',name:'lookup',arguments:'{}'})));
  assert(a.event(e('response.output_item.done','tool1',{response_id:'r1',item})));
  assert(!a.event(e('response.output_item.done','tool2',{response_id:'r1',item})));
  assert.equal(tasks.length,1);
  assert(a.event(e('response.output_audio.done','audio-done',{response_id:'r2',item_id:'item1',output_index:0,content_index:0})));
  assert(a.event(e('response.done','done',{response:{id:'r2',status:'completed'}})));
  assert(!evidence.some(x=>x.kind==='digital-drain'));
  player.drain(); a.observe();
  assert(evidence.some(x=>x.kind==='digital-drain'));
  assert.deepEqual(log.filter(x=>x[0]==='append'),[['append',1,0],['append',2,0]]);
});
test('Realtime GA config and interruption command offsets are explicit', () => {
  assert.deepEqual(openAiRealtimeConfig().session.audio.input.format,{type:'audio/pcm',rate:24000});
  assert.throws(()=>openAiRealtimeInterrupt({responseId:'r',itemId:'i'}));
  assert.deepEqual(openAiRealtimeInterrupt({responseId:'r',itemId:'i',contentIndex:0,audioEndMs:20}),
    [{type:'response.cancel',response_id:'r'},{type:'conversation.item.truncate',item_id:'i',content_index:0,audio_end_ms:20}]);
  const {a}=harness(createOpenAiRealtimePcmAdapter); realtimeReady(a);
  assert(a.event(e('response.created','r',{response:{id:'r'}})));
  assert(!a.event(e('response.output_audio.delta','bad',{response_id:'r',item_id:'i',output_index:0,content_index:0,delta:'AA=='})));
  assert(!a.event(e('response.output_audio.delta','late',{response_id:'r',item_id:'i',output_index:0,content_index:0,delta:pcm})));
});
