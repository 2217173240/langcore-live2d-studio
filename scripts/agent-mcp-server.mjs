#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP (Model Context Protocol) server for LangCore Live2D Studio.
 *
 * Bridges standard MCP tool calls from Coding Agents (Claude Code, Codex, Cursor, OpenClaw)
 * or Neuro-sama-style orchestrators to the local Agent Driver HTTP bridge (`/api/agent/*`).
 *
 * Environment:
 *   AGENT_DRIVER_URL  Base URL of the running Vite dev server (default: http://127.0.0.1:5179)
 */

import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// --body <loopback-origin> <port> is opt-in. Default MCP remains a standalone client.
const body = process.argv[2] === '--body'
  ? await (await import('../server/petBridge.ts')).startPetBridge(Number(process.argv[4]), process.argv[3])
  : null;
const BASE_URL = body?.url ?? (process.env.AGENT_DRIVER_URL || 'http://127.0.0.1:5179').replace(/\/+$/, '');
const BRIDGE_TIMEOUT_MS = 15_000;
const MAX_STDIN_LINE_BYTES = 10 * 1024 * 1024;
const SERVER_INFO = {
  name: 'langcore-live2d-agent-driver',
  version: '1.0.0',
};
const VERSIONS = ['2026-07-28', '2025-11-25', '2024-11-05'];
const commandProperties = {
  version: { type: 'integer', enum: [1] },
  idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
  requestId: { type: 'string' },
};

const TOOLS = [
  {
    name: 'avatar_get_capabilities',
    description:
      'USE FOR: discovering Studio/Pet clients, character IDs, expressions and props before driving an avatar. DO NOT USE FOR: tracking playback or export results (avatar_get_operation).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'avatar_perform',
    description:
      'USE FOR: transient clips with speech, gestures, keyframes or WebM recording. Queue clips or use mode="interrupt" to replace playback with a new clip. DO NOT USE FOR: persistent changes (avatar_set_state), props alone (avatar_toggle_props), or an immediate stop without replacement (avatar_interrupt).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...commandProperties,
        awaitExport: { type: 'boolean', description: 'With record, wait up to 120 seconds for the export receipt.' },
        track: { type: 'string', enum: ['performance', 'gesture'] },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
        mode: { type: 'string', enum: ['queue', 'interrupt'] },
        characterId: { type: 'string' },
        expression: { type: 'string' },
        props: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
        speech: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            audioUrl: { type: 'string' },
            audioBase64: { type: 'string' },
            audioMime: { type: 'string' },
            rate: { type: 'number' },
            durationSec: { type: 'number' },
          },
        },
        keyframes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              t: { type: 'number' },
              ease: { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut'] },
              params: {
                type: 'object',
                additionalProperties: { type: 'number' },
              },
            },
            required: ['t', 'params'],
          },
        },
        durationSec: { type: 'number' },
        record: {
          type: 'object',
          properties: {
            outputPath: { type: 'string' },
            fps: { type: 'number' },
            videoBitsPerSecond: { type: 'number' },
            mimeType: { type: 'string' },
          },
          required: ['outputPath'],
        },
      },
    },
  },
  {
    name: 'avatar_set_state',
    description:
      'USE FOR: persistent semantic state, character or expression changes and parameter overrides. DO NOT USE FOR: transient clips (avatar_perform) or props alone (avatar_toggle_props).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...commandProperties,
        ttlMs: { type: 'number', exclusiveMinimum: 0, maximum: 30000 },
        state: {
          type: 'string',
          enum: ['idle', 'listening', 'thinking', 'speaking', 'working', 'error'],
        },
        characterId: { type: 'string' },
        expression: { type: 'string' },
        props: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
        params: {
          type: ['object', 'null'],
          additionalProperties: { type: 'number' },
        },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
      },
    },
  },
  {
    name: 'avatar_toggle_props',
    description:
      'USE FOR: changing only prop visibility by IDs from avatar_get_capabilities. DO NOT USE FOR: character or expression changes (avatar_set_state) or temporary clips (avatar_perform).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...commandProperties,
        props: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
      },
      required: ['props'],
    },
  },
  {
    name: 'avatar_interrupt',
    description:
      'USE FOR: immediate barge-in or scoped cancellation that bypasses queued commands. DO NOT USE FOR: replacing playback with a new clip (avatar_perform with mode="interrupt").',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...commandProperties,
        operationId: { type: 'string' },
        scope: { type: 'string', enum: ['performance', 'gesture', 'speech', 'all'] },
        resetState: { type: 'boolean' },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
      },
    },
  },
  {
    name: 'avatar_get_operation',
    description: 'USE FOR: checking playback and recording results of an accepted operation by ID. DO NOT USE FOR: discovering characters, clients or available props (avatar_get_capabilities).',
    inputSchema: {
      type: 'object',
      properties: { operationId: { type: 'string', minLength: 1 } },
      required: ['operationId'],
      additionalProperties: false,
    },
  },
];

const exposedTools = body ? (await import('./cpmo/tools.mjs')).bodyTools(TOOLS) : TOOLS;

function writeResponse(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

let bridgeMutationChain = Promise.resolve();
const producerId = randomUUID();
let sequence = 0;
const pending = new Set();

async function fetchBridge(method, pathname, payload, signal, client) {
  const timeout = AbortSignal.timeout(BRIDGE_TIMEOUT_MS);
  const init = {
    method,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      ...(payload !== undefined && { 'Content-Type': 'application/json' }),
      ...(body && { authorization: 'Bearer ' + body.token, 'x-body-client': client ?? '' }),
    },
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  };
  const res = await fetch(`${BASE_URL}${pathname}`, init);
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  // The legacy audioOwnerClientId field is also used for silent receipt
  // routing. In the body profile never advertise it as an audio lease.
  if (body && pathname === '/api/agent/perform' && parsed?.audioOwnerClientId) {
    parsed.reportingClientId = parsed.audioOwnerClientId;
    parsed.audioOwnerClientId = null;
  }
  return { ok: res.ok, status: res.status, data: parsed };
}

function callBridge(method, pathname, payload) {
  if (method === 'GET' || method === 'HEAD') {
    return fetchBridge(method, pathname);
  }
  // Stamp at stdin admission, including commands still waiting in the FIFO.
  const client = body?.client();
  if (body && !client) return { ok: false, status: 503, data: { error: 'DISCONNECTED' } };
  const { version = 1 } = payload;
  const command = { ...payload, version, producerId, seq: ++sequence };
  if (pathname === '/api/agent/interrupt') {
    const stop = fetchBridge(method, pathname, command, undefined, client);
    // Only an accepted, unqualified stop subsumes every pending mutation.
    // Scoped cancellation is decided against actual recipients at the bridge.
    if (!command.operationId && (command.target ?? 'all') === 'all' && (command.scope ?? 'all') === 'all') {
      const before = bridgeMutationChain;
      bridgeMutationChain = stop.then(result => {
        if (!result.ok || result.data?.replayed) return before;
        for (const item of pending) if (item.seq < command.seq) item.controller.abort();
      }, () => before);
    } else {
      // Keep later mutations behind this stop, without making the stop wait.
      bridgeMutationChain = Promise.allSettled([bridgeMutationChain, stop]);
    }
    return stop;
  }
  const item = { seq: command.seq, controller: new AbortController() };
  pending.add(item);
  const task = bridgeMutationChain.then(async () => {
    const { signal } = item.controller;
    try {
      if (!signal.aborted) return await fetchBridge(method, pathname, command, signal, client);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
    return { ok: false, status: 409, data: { error: 'SUPERSEDED_BY_STOP' } };
  }).finally(() => pending.delete(item));
  bridgeMutationChain = task.catch(() => undefined);
  return task;
}

async function awaitRecording(operationId) {
  const signal = AbortSignal.timeout(120_000);
  try {
    while (!signal.aborted) {
      const result = await fetchBridge('GET', '/api/agent/operations/' + encodeURIComponent(operationId), undefined, signal);
      if (!result.ok || result.data.recipients?.some(recipient =>
        ['exported', 'failed', 'interrupted'].includes(recipient.recording))) return result;
      await delay(200, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  return { ok: false, status: 504, data: { error: 'EXPORT_TIMEOUT', operationId } };
}

async function executeTool(name, args) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  if (body) {
    const tool = exposedTools.find(t => t.name === name);
    if (!tool || (args !== undefined && args !== safeArgs) || Array.isArray(safeArgs) || Object.keys(safeArgs).some(k => !Object.hasOwn(tool.inputSchema.properties, k)) ||
        safeArgs.scope === 'speech' || (safeArgs.track === 'gesture' && safeArgs.expression !== undefined) ||
        (safeArgs.version !== undefined && safeArgs.version !== 1)) {
      return { ok: false, status: 422, data: { error: 'BODY_ONLY' } };
    }
    if (name === 'avatar_observe') return body.observe();
    if (name === 'avatar_focus') return body.focus(safeArgs);
    // Resolve the default before admission. The ledger, stop fences and
    // renderer must all use the same track even for keyframe-only calls.
    if (name === 'avatar_perform' && safeArgs.track === undefined) {
      safeArgs.track = safeArgs.expression === undefined ? 'gesture' : 'performance';
    }
  }
  switch (name) {
    case 'avatar_get_capabilities':
      return callBridge('GET', '/api/agent/status');
    case 'avatar_get_operation':
      if (typeof safeArgs.operationId !== 'string' || !/^[\w-]+$/.test(safeArgs.operationId)) {
        return { ok: false, status: 400, data: { error: 'Invalid operationId' } };
      }
      return callBridge('GET', '/api/agent/operations/' + encodeURIComponent(safeArgs.operationId));
    case 'avatar_perform': {
      const { awaitExport, ...command } = safeArgs;
      const accepted = await callBridge('POST', '/api/agent/perform', command);
      if (awaitExport === true && command.record && accepted.ok && accepted.data.operationId) {
        return awaitRecording(accepted.data.operationId);
      }
      return accepted;
    }
    case 'avatar_set_state':
      return callBridge('POST', '/api/agent/state', safeArgs);
    case 'avatar_toggle_props':
      return callBridge('POST', '/api/agent/state', {
        version: safeArgs.version,
        idempotencyKey: safeArgs.idempotencyKey,
        requestId: safeArgs.requestId,
        props: safeArgs.props ?? {},
        target: safeArgs.target,
      });
    case 'avatar_interrupt':
      return callBridge('POST', '/api/agent/interrupt', safeArgs);
    default:
      return { ok: false, status: 400, data: { error: `Unknown tool: ${name}` } };
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and expect no reply
  if (id === undefined || id === null) {
    return;
  }

  const version = params?._meta?.['io.modelcontextprotocol/protocolVersion'];
  if (version !== undefined && !VERSIONS.includes(version)) {
    writeResponse({ jsonrpc: '2.0', id, error: { code: -32022, message: 'Unsupported protocol version',
      data: { supported: VERSIONS, requested: version } } });
    return;
  }
  const modern = version === VERSIONS[0] || method === 'server/discover'
    ? { resultType: 'complete', _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO } } : {};
  if (method === 'server/discover') {
    writeResponse({ jsonrpc: '2.0', id, result: {
      ...modern, supportedVersions: VERSIONS, capabilities: { tools: {} },
    } });
    return;
  }
  if (method === 'initialize') {
    writeResponse({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === 'ping') {
    writeResponse({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    writeResponse({
      jsonrpc: '2.0',
      id,
      result: { ...modern, tools: exposedTools },
    });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments;
    try {
      const outcome = await executeTool(toolName, toolArgs);
      const payload = outcome.ok
        ? outcome.data
        : {
            ...(outcome.data && typeof outcome.data === 'object' && !Array.isArray(outcome.data)
              ? outcome.data
              : { data: outcome.data }),
            status: outcome.status,
          };
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          ...modern,
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, body ? 0 : 2),
            },
          ],
          isError: !outcome.ok,
        },
      });
    } catch (err) {
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          ...modern,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                error: `Bridge unreachable at ${BASE_URL}: ${err instanceof Error ? err.message : String(err)}`,
              }),
            },
          ],
          isError: true,
        },
      });
    }
    return;
  }

  writeResponse({
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${String(method)}`,
    },
  });
}

function processLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeResponse({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    writeResponse({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });
    return;
  }
  void handleRequest(parsed);
}

let lineChunks = [];
let lineBytes = 0;
let droppingOversizedLine = false;

function handleStdinChunk(chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const nl = chunk.indexOf(0x0a, offset);
    if (nl === -1) {
      if (!droppingOversizedLine) {
        const part = chunk.subarray(offset);
        if (lineBytes + part.length > MAX_STDIN_LINE_BYTES) {
          lineChunks = [];
          lineBytes = 0;
          droppingOversizedLine = true;
          writeResponse({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: `Request line exceeds ${MAX_STDIN_LINE_BYTES} bytes` },
          });
        } else {
          lineChunks.push(part);
          lineBytes += part.length;
        }
      }
      break;
    }

    const part = chunk.subarray(offset, nl);
    offset = nl + 1;
    if (droppingOversizedLine) {
      droppingOversizedLine = false;
      continue;
    }
    if (lineBytes + part.length > MAX_STDIN_LINE_BYTES) {
      lineChunks = [];
      lineBytes = 0;
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: `Request line exceeds ${MAX_STDIN_LINE_BYTES} bytes` },
      });
      continue;
    }
    lineChunks.push(part);
    const full = Buffer.concat(lineChunks, lineBytes + part.length).toString('utf8');
    lineChunks = [];
    lineBytes = 0;
    processLine(full);
  }
}

process.stdin.on('data', (chunk) => {
  handleStdinChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
});

process.stdin.on('end', () => {
  if (body) void body.close();
  // A pipe can close immediately after its final JSON object.
  if (lineBytes > 0 && !droppingOversizedLine) handleStdinChunk(Buffer.from('\n'));
});
