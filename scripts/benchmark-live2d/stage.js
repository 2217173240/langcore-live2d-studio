import { parseRigManifest } from '@studio/characters/parseRig';
import { Live2DWebGLRenderer } from '@studio/engine/webglRenderer';
import { Live2DPhysicsEngine } from '@studio/engine/physics';
import * as runtimeTypes from '@studio/types/live2d';
import { createDefaultParams, PARAM_DEFINITIONS, VOWEL_PRESETS } from '@inputs/types/live2d';

const options = {
  panX: 0, panY: 0, zoom: 1, backgroundStyle: 'transparent',
  showMeshWireframe: false, showPivots: false, showBounds: false,
};
const physics = {
  enabled: true, hairStiffness: 1, hairDamping: 0.72, eyeJellyIntensity: 1.15,
  clothIntensity: 1.15, earBounce: 1.1, bustIntensity: 1, bustSoftness: 1,
  breathEnabled: true, breathSpeed: 1, breathAmp: 1, ledPulse: true,
  autoBlink: false, blinkInterval: 3.4,
};

// 固定 60 Hz 控制轨迹。语音复用项目真实口型，手动眨眼使各轮输入一致。
function applyInput(input, frame, mode) {
  if (mode === 'static' || mode === 'idle') return;
  const t = frame / 60;
  const blink = Math.max(0, 1 - Math.abs((frame % 113) - 6) / 6);
  input.ParamEyeLOpen = 1 - blink;
  input.ParamEyeROpen = 1 - (frame % 339 < 13 ? 0 : blink);
  if (mode === 'blink') return;
  input.ParamAngleX = 27 * Math.sin(1.71 * t);
  input.ParamAngleY = 19 * Math.sin(1.15 * t);
  input.ParamAngleZ = 18 * Math.cos(0.87 * t);
  input.ParamBodyAngleX = 10 * Math.sin(1.71 * t - 0.3);
  input.ParamBodyAngleZ = 7 * Math.cos(0.87 * t - 0.5);
  input.ParamEyeBallX = 0.6 * Math.sin(2.2 * t);
  input.ParamEyeBallY = 0.5 * Math.cos(1.3 * t);
  input.ParamArmL = 0.75 * Math.sin(1.2 * t);
  input.ParamArmR = 0.75 * Math.cos(1.3 * t);
  Object.assign(input, VOWEL_PRESETS[Math.floor(frame / 9) % VOWEL_PRESETS.length].params);
}

// 分析页独立计数，计时页直接调用浏览器的原生 WebGL2 方法。
function instrument(gl) {
  const count = { draws: 0, indices: 0, uploads: 0, bytes: 0, textureBinds: 0 };
  const wrap = (name, record) => {
    const call = gl[name].bind(gl);
    gl[name] = (...args) => {
      record(...args);
      return call(...args);
    };
  };
  wrap('drawElements', (_, n) => { count.draws++; count.indices += n; });
  wrap('drawArrays', () => { count.draws++; });
  wrap('bindTexture', () => { count.textureBinds++; });
  function upload(data, offset = 0, length = 0) {
    if (typeof data === 'number' || !data) return;
    const bytes = data.BYTES_PER_ELEMENT || 1;
    count.uploads++;
    count.bytes += length ? length * bytes : data.byteLength - offset * bytes;
  }
  wrap('bufferSubData', (_, dst, data, start, length) => upload(data, start, length));
  wrap('bufferData', (_, data, usage, start, length) => upload(data, start, length));
  return count;
}

function read(gl, width, height) {
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

function assertHealthy(actor) {
  const {gl, id, w, h} = actor;
  const error = gl.getError();
  if (error || gl.isContextLost() || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) {
    throw new Error(id + ': WebGL error=' + error + ', lost=' + gl.isContextLost() +
      ', buffer=' + gl.drawingBufferWidth + 'x' + gl.drawingBufferHeight);
  }
}

async function pixelsOf({gl, w, h, id}) {
  const rgba = read(gl, w, h);
  let visible = 0;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] > 0) visible++;
  if (!visible || visible === w * h) throw new Error('Unexpected alpha coverage for ' + id);
  const hash = await crypto.subtle.digest('SHA-256', rgba);
  return { visible, sha256: Array.from(new Uint8Array(hash), v => v.toString(16).padStart(2, '0')).join('') };
}

function layout(count, width, height) {
  // 每个画布对应一个模型。整数边界共享相邻边缘，所有画布的总绘制面积等于视口。
  const rows = Math.min(count, Math.max(1, Math.round(Math.sqrt(count * 0.75 * height / width))));
  const cells = [];
  for (let row = 0; row < rows; row++) {
    const cols = Math.round((row + 1) * count / rows) - cells.length;
    const y = Math.round(row * height / rows);
    const h = Math.round((row + 1) * height / rows) - y;
    for (let col = 0; col < cols; col++) {
      const x = Math.round(col * width / cols);
      const w = Math.round((col + 1) * width / cols) - x;
      cells.push({x, y, w, h});
    }
  }
  return cells;
}

// Old engines expose normal objects, new ones also support a reusable pose buffer.
const createRuntimeInput = Reflect.get(runtimeTypes, 'createPoseBuffer') ?? runtimeTypes.createDefaultParams;
async function load({pack, rig}, {x, y, w, h}, runtime) {
  const el = document.createElement('canvas');
  el.style.cssText = 'position:absolute;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px';
  document.body.append(el);
  const renderer = new Live2DWebGLRenderer(el);
  const manifest = parseRigManifest(rig, pack.id);
  await renderer.loadRig(manifest, pack.render);
  const engine = new Live2DPhysicsEngine();
  engine.setExpressive?.(pack.render?.expressive === true);
  return {
    id: pack.id, renderer, gl: el.getContext('webgl2'), w, h,
    input: runtime ? createRuntimeInput() : createDefaultParams(), engine,
    parts: manifest.parts.length,
  };
}

// Count native handles only on the verification page. Timed draws never use wrappers.
function trackFences(gl) {
  const pending = new Set();
  const stats = { created: 0, deleted: 0, flushes: 0, frames: [] };
  const create = gl.fenceSync.bind(gl), remove = gl.deleteSync.bind(gl);
  const flush = gl.flush.bind(gl);
  gl.flush = () => { stats.flushes++; flush(); };
  gl.fenceSync = (...args) => {
    if (pending.size) throw new Error('Overlapping GPU checkpoints');
    const fence = create(...args);
    if (fence) {
      pending.add(fence);
      stats.created++;
    }
    return fence;
  };
  gl.deleteSync = fence => {
    if (fence && !pending.delete(fence)) throw new Error('Unknown GPU checkpoint');
    if (fence) stats.deleted++;
    remove(fence);
  };
  return stats;
}

// Pin time only in the separate verification page, including tail and glint effects.
window.verifyPoses = async ({packs, width, height, runtime, cadence}) => {
  const rows = [], pacing = [];
  let stamp = 1000;
  for (const pack of packs) {
    const actor = await load(pack, {x:0, y:0, w:width, h:height}, runtime);
    const {renderer, input, gl} = actor;
    const stats = cadence && actor.parts >= 128 ? trackFences(gl) : null;
    try {
      Object.defineProperty(performance, 'now', {value: () => stamp, configurable: true});
      for (const { id, min, max, defaultValue } of PARAM_DEFINITIONS) {
        for (const value of [defaultValue === min ? max : min, defaultValue]) {
          input[id] = value;
          stamp += 17;
          renderer.render(input, options);
          rows.push({id:actor.id + '/' + id + '=' + value, ...await pixelsOf(actor)});
          assertHealthy(actor);
        }
      }
      if (stats) {
        // 25 fast presentations, one intervening slow frame and a live fence on disposal.
        for (let frame = 0; frame < 26; frame++) {
          const dt = frame === 14 ? 17 : 8;
          stamp += dt;
          input.ParamAngleX = frame - 13;
          const before = stats.flushes;
          renderer.render(input, options);
          stats.frames.push({dt, flushes: stats.flushes - before, ...await pixelsOf(actor)});
          assertHealthy(actor);
          await new Promise(requestAnimationFrame);
        }
        pacing.push(stats);
      }
    } finally {
      delete performance.now;
      renderer.dispose();
      gl.canvas.remove();
      if (stats && stats.created !== stats.deleted) throw new Error('Leaked GPU checkpoint for ' + actor.id);
    }
  }
  return { rows, pacing };
};

window.runStage = async ({packs, width, height, frames, warmup, mode, profile, live, runtime, sync}) => {
  const cells = layout(packs.length, width, height);
  const actors = await Promise.all(packs.map((p, i) => load(p, cells[i], runtime)));
  const context = actors[0].gl;
  const debug = context.getExtension('WEBGL_debug_renderer_info');
  const gpu = context.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : context.RENDERER);
  const active = mode === 'mixed' || mode === 'idle';
  const config = {...physics, enabled: active, breathEnabled: active, ledPulse: active};
  const pixel = new Uint8Array(4);
  function draw(frame, step = 1 / 60) {
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      applyInput(a.input, frame + i * 17, mode);
      const params = a.engine.update(step, a.input, config, false);
      a.renderer.render(params, options);
    }
    // A callback is not a finished frame. Optionally require completion on every surface every tick.
    if (sync) {
      for (const { gl } of actors) gl.flush();
      for (const { gl, w, h } of actors) gl.readPixels(w >> 1, h >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    }
  }
  // rAF 的时间戳可能仍指向加载贴图前的帧。以回调实际执行的时刻统计主线程节奏。
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
  for (let i = 0; i < warmup; i++) {
    if (live) await nextFrame();
    draw(i);
  }
  const before = await Promise.all(actors.map(pixelsOf));
  actors.forEach(assertHealthy);
  const counters = profile ? actors.map(a => instrument(a.gl)) : null;
  const intervals = [];
  const initial = live ? await nextFrame() : 0;
  const start = performance.now();
  if (live) {
    let previous = initial;
    for (let i = 0; i < frames; i++) {
      const now = await nextFrame();
      if (document.hidden) throw new Error('Page hidden during live sample');
      const step = now - previous;
      intervals.push(Math.round(step * 1000) / 1000);
      draw(warmup + (now - initial) * 0.06, step / 1000);
      previous = now;
    }
  } else {
    for (let i = 0; i < frames; i++) draw(i + warmup);
  }
  const submitted = performance.now();
  // 每个上下文都先发出命令，再同步读取最后一帧的像素。只在轮次末尾等待。
  for (const a of actors) a.gl.flush();
  for (const a of actors) read(a.gl, 1, 1);
  const elapsedMs = performance.now() - start;
  const after = await Promise.all(actors.map(pixelsOf));
  actors.forEach(assertHealthy);
  const tiles = actors.map(({id, parts, w, h}, i) => {
    if (counters && mode === 'mixed' && counters[i].draws < frames) throw new Error('Missing draws: ' + id);
    if (mode === 'mixed' && before[i].sha256 === after[i].sha256) throw new Error('Frozen output: ' + id);
    return {id, parts, w, h, before: before[i], after: after[i], counts: counters?.[i]};
  });
  const result = {gpu, frames, elapsedMs, submitMs: submitted - start, tiles,
    inputFields: Object.keys(actors[0].input).length, poseBuffer: runtime && createRuntimeInput !== runtimeTypes.createDefaultParams};
  if (live) {
    const sorted = [...intervals].sort((a,b) => a-b);
    const percentile = p => sorted[Math.ceil(frames * p) - 1];
    result.rAF = {
      callbacksHz: 1000 * frames / intervals.reduce((a,b) => a+b, 0),
      p50ms: percentile(0.5), p95ms: percentile(0.95), p99ms: percentile(0.99),
      maxMs: sorted.at(-1), intervalsMs: intervals,
    };
  }
  return result;
};
