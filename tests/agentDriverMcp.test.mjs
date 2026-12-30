import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { WebSocket } from 'ws';
import { bridge, until } from './agentPlaybackBridge.mjs';

async function mcp(t) {
  const { base, url, server, status } = await bridge(t);
  const studio = new WebSocket(url('studio'));
  await once(studio, 'message');
  studio.send(JSON.stringify({ type: 'hello', capabilities: { supportsPlaybackId: true, canRecord: true } }));
  await until(() => status().clients[0]?.canRecord);
  const requests = [], polls = [];
  server.on('request', req => {
    if (req.url.startsWith('/api/agent/operations/')) polls.push(req.url);
    if (req.method !== 'POST' || req.url.includes('upload-export')) return;
    let text = '';
    req.on('data', data => { text += data; });
    req.on('end', () => requests.push(JSON.parse(text)));
  });
  const child = spawn(process.execPath, ['scripts/agent-mcp-server.mjs'], {
    env: { ...process.env, AGENT_DRIVER_URL: new URL(base).origin }, stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  const replies = new Map();
  createInterface({ input: child.stdout }).on('line', line => {
    const { id, result } = JSON.parse(line);
    replies.set(id, result);
  });
  let sequence = 0;
  async function call(name, args = {}) {
    const id = ++sequence;
    child.stdin.write(JSON.stringify({ id, jsonrpc: '2.0', method: name ? 'tools/call' : 'tools/list',
      params: { name, arguments: args } }) + '\n');
    await until(() => replies.has(id));
    const result = replies.get(id);
    if (!name) return result.tools;
    assert.equal(result.isError, false, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  return { call, studio, requests, polls, base };
}

test('MCP advertises closed schemas and routing, sends strict commands and strips awaitExport', async t => {
  const { call, requests, polls } = await mcp(t);
  const tools = await call();
  assert.equal(tools.length, 6);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.match(tool.description, /USE FOR: .+DO NOT USE FOR: /);
  }
  assert.equal(tools.find(t => t.name === 'avatar_perform').inputSchema.properties.awaitExport.type, 'boolean');
  await call('avatar_set_state', { state: 'idle' });
  await call('avatar_toggle_props', { props: {} });
  await call('avatar_perform', { awaitExport: true, durationSec: 1 });
  await call('avatar_interrupt');
  assert.deepEqual(requests.map(m => m.version), [1, 1, 1, 1]);
  assert.equal('awaitExport' in requests[2], false);
  assert.deepEqual(polls, []);
});

for (const terminal of ['exported', 'failed', 'interrupted']) {
  test('awaitExport returns the ' + terminal + ' receipt without blocking later commands', async t => {
    const { call, studio, polls, base } = await mcp(t);
    const message = once(studio, 'message', { signal: AbortSignal.timeout(3000) });
    const receipt = call('avatar_perform', { record: { outputPath: 'capture.webm' }, awaitExport: true });
    const { operationId, playbackId, requestId } = JSON.parse((await message)[0]);
    await until(() => polls.length > 0);
    assert.equal(polls[0], '/api/agent/operations/' + operationId);
    assert.ok((await call('avatar_set_state', { state: 'thinking' })).operationId);
    if (terminal === 'exported') {
      studio.send(JSON.stringify({ type: 'event', event: 'done', requestId, playbackId }));
      const upload = await fetch(base + 'upload-export?path=capture.webm&playbackId=' + playbackId,
        { method: 'POST', body: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]) });
      assert.equal(upload.status, 200);
    } else if (terminal === 'failed') {
      studio.send(JSON.stringify({ type: 'event', event: 'error', component: 'recording', requestId, playbackId }));
    } else {
      await call('avatar_interrupt');
    }
    const result = await receipt;
    assert.equal(result.operationId, operationId);
    assert.equal(result.recipients[0].recording, terminal);
    assert.ok(polls.length >= 2);
  });
}
