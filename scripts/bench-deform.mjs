#!/usr/bin/env node
// Unclamped CPU benchmark of the real per-frame deformation path in src/engine/webglRenderer.ts.
// Bundles the shipping TS with esbuild, drives Live2DPhysicsEngine.update -> Live2DWebGLRenderer.render
// against a no-op WebGL2 stub (so GPU/driver time is excluded), and times deformPart per call.
// Usage: node scripts/bench-deform.mjs [--json] [--hashes-only] [--runs 3] [--frames 1680] [--warmup 560] [--rigs kuroha,langcore,seria,./path/to/package]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PerformanceObserver } from 'node:perf_hooks';
import { resolvePartFile, resolveRigFile } from './packPaths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const FRAMES = Number(opt('frames', 1680));
const WARMUP = Number(opt('warmup', 560));
const HASHES_ONLY = argv.includes('--hashes-only');
const POSE_FRAMES = 40;

// ---------- rig sources ----------
// A --rigs entry with a slash is a package-format pack folder; anything else is a bundled pack id.
function packRig(id) {
  const pkgDir = /[\\/]/.test(id) ? path.resolve(id) : null;
  const packFile = pkgDir ? path.join(pkgDir, 'pack.json') : path.join(ROOT, 'src/characters', id, 'pack.json');
  if (!fs.existsSync(packFile)) return null;
  const pack = JSON.parse(fs.readFileSync(packFile, 'utf8'));
  const rigFile = resolveRigFile({ pack, baseDir: pkgDir ?? PUBLIC });
  return rigFile && fs.existsSync(rigFile) ? { id: pkgDir ? path.basename(pkgDir) : id, rigFile, render: pack.render } : null;
}

// Pack-independent rig so the bench still runs in single-pack source-ZIP mode.
async function syntheticRig() {
  const { PNG } = await import('pngjs');
  const dir = path.join(os.tmpdir(), 'langcore-bench-synthetic');
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true });
  const P = (id, group, x, y, w, h, mesh = 12) => ({ id, name: id, group, pivot: [x + w / 2, y], meshCols: mesh, meshRows: mesh,
    src: `./parts/${id}.png`, bounds: { x, y, w, h }, visible: true, opacity: 1 });
  const parts = [
    P('back_hair', 'hair', 300, 200, 260, 440, 16), P('arm_R', 'body', 270, 370, 125, 340), P('arm_L', 'body', 470, 370, 125, 340),
    P('body_inner', 'body', 330, 360, 200, 500, 14), P('face_base', 'head', 360, 230, 150, 160, 16), P('nose', 'face', 425, 310, 14, 14, 4),
    ...['R', 'L'].flatMap((s, k) => ['sclera', 'iris', 'highlight_main', 'lashes_upper', 'lashes_lower', 'closed']
      .map((r) => P(`eye_${s}_${r}`, 'face', 395 + k * 50, 290, 34, 22, 6))),
    ...['cavity', 'tongue', 'teeth', 'lip_open', 'pout', 'closed'].map((r) => P(`mouth_${r}`, 'face', 418, 325, 30, 18, 8)),
    P('brow_R', 'face', 392, 270, 36, 10, 6), P('brow_L', 'face', 440, 270, 36, 10, 6),
    P('hair_side_R', 'hair', 330, 220, 70, 320, 12), P('hair_side_L', 'hair', 470, 220, 70, 320, 12), P('hair_bangs', 'hair', 350, 200, 170, 140, 16),
  ].map((p, i) => ({ ...p, zIndex: i }));
  for (const p of parts) {
    const png = new PNG({ width: p.bounds.w, height: p.bounds.h });
    png.data.fill(255);
    fs.writeFileSync(path.join(dir, 'parts', `${p.id}.png`), PNG.sync.write(png));
  }
  const rig = { schema: 2, modelName: 'synthetic', version: '1.0.0', canvasWidth: 864, canvasHeight: 1152, headPivot: [432, 346],
    neckPivot: [432, 369], eyeLCenter: [454, 302], eyeRCenter: [411, 302], mouthCenter: [434, 332],
    bust: { left: [457.8, 439.35], right: [406.2, 439.35], radius: [24.51, 22.5492], amount: 0.6 }, parts };
  const rigFile = path.join(dir, 'rig.json');
  fs.writeFileSync(rigFile, JSON.stringify(rig));
  return { id: 'synthetic', rigFile, render: null };
}

// ---------- browser stubs (no GPU work; GL calls are counted no-ops) ----------
let glCalls = 0;
function installStubs(rigFile) {
  // Proxy sits on the prototype: first access defines a plain own property, later accesses never hit the trap.
  // Draw/state calls return undefined like real GL; only create*/get* yield objects. No per-call allocation.
  let nConst = 0;
  const SHARED = {};
  const gl = Object.create(new Proxy({}, { get(_, k, recv) {
    if (typeof k !== 'string') return undefined;
    const v = /^[A-Z0-9_]+$/.test(k) ? ++nConst : k === 'isContextLost' ? () => false
      : k.startsWith('create') ? () => { glCalls++; return {}; } : k.startsWith('get') ? () => { glCalls++; return SHARED; }
        : () => { glCalls++; };
    Object.defineProperty(recv, k, { value: v, writable: true });
    return v;
  } }));
  const resolveAsset = (src) => {
    const resolved = resolvePartFile({ rigFile, src, publicDir: PUBLIC });
    if (resolved.kind !== 'local') throw new Error(`part ${src} is ${resolved.kind}`);
    return resolved.filePath;
  };
  const decodeAlpha = (file) => {
    if (!file.endsWith('.png')) return null; // .webp alpha cannot be decoded here; readAlpha then gets an opaque map
    return globalThis.__PNG.sync.read(fs.readFileSync(file)).data;
  };
  globalThis.Image = class {
    set src(url) {
      this.file = resolveAsset(url);
      const b = fs.readFileSync(this.file);
      const png = b.readUInt32BE(12) === 0x49484452; // IHDR
      this.naturalWidth = this.width = png ? b.readUInt32BE(16) : 64;
      this.naturalHeight = this.height = png ? b.readUInt32BE(20) : 64;
      setImmediate(() => this.onload?.());
    }
    decode() { return Promise.resolve(); }
  };
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => {
    let img = null;
    return { drawImage(i) { img = i; }, getImageData: (x, y, w, h) =>
      ({ data: decodeAlpha(img.file) ?? new Uint8ClampedArray(w * h * 4).fill(255) }) };
  } }) };
  const win = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
  globalThis.window = win;
  return { getContext: () => gl, clientWidth: 720, clientHeight: 960, width: 0, height: 0, ownerDocument: { defaultView: win },
    addEventListener() {}, removeEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 720, height: 960 }) };
}

async function bundle() {
  const esbuild = await import('esbuild');
  const out = path.join(os.tmpdir(), `langcore-bench-${process.pid}.mjs`);
  await esbuild.build({ stdin: { resolveDir: ROOT, loader: 'ts', contents: [
    "export { Live2DWebGLRenderer } from './src/engine/webglRenderer.ts';",
    "export { Live2DPhysicsEngine } from './src/engine/physics.ts';",
    "export { parseRigManifest } from './src/characters/parseRig.ts';",
    "export { createDefaultParams, VOWEL_PRESETS } from './src/types/live2d.ts';"].join('\n') },
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: !process.env.BENCH_NOMINIFY, outfile: out, logLevel: 'error' });
  return out;
}

const stats = (a) => {
  const s = Float64Array.from(a).sort(); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { avg: s.reduce((x, y) => x + y, 0) / s.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), n: s.length };
};

// ---------- child: one rig, one process ----------
async function child(rigSpec, bundlePath) {
  const realNow = performance.now.bind(performance);
  let simMs = 0;
  performance.now = () => simMs; // deterministic 60 Hz clock for render() physics/time terms
  globalThis.__PNG = (await import('pngjs')).PNG;
  const canvas = installStubs(rigSpec.rigFile);
  const m = await import(pathToFileURL(bundlePath).href);
  const manifest = m.parseRigManifest(JSON.parse(fs.readFileSync(rigSpec.rigFile, 'utf8')), rigSpec.id);
  const r = new m.Live2DWebGLRenderer(canvas);
  await r.loadRig(manifest, rigSpec.render ?? undefined);
  if (!r.parts?.length) throw new Error(`rig ${rigSpec.id} did not load`);
  const verts = r.parts.reduce((n, p) => n + p.basePositions.length / 2, 0);
  const physics = new m.Live2DPhysicsEngine();
  const physCfg = { enabled: true, hairStiffness: 0.6, hairDamping: 0.5, eyeJellyIntensity: 0.5, clothIntensity: 0.5, earBounce: 0.5,
    bustIntensity: 0.5, bustSoftness: 0.5, breathEnabled: true, breathSpeed: 1, breathAmp: 0.5, autoBlink: false, blinkInterval: 4, ledPulse: false };
  const vowel = (id) => m.VOWEL_PRESETS.find((v) => v.id === id).params;
  const base = m.createDefaultParams();
  const poses = [{}, { ParamMouthOpenY: 1 }, vowel('O'), vowel('U'),
    { ParamMouthForm: 1, ParamEyeLSmile: 1, ParamEyeRSmile: 1, ParamCheek: 0.6 },
    { ParamAngleX: 25, ParamAngleY: 10, ParamAngleZ: -8, ParamEyeBallX: 0.6, ParamBodyAngleX: 8 },
    { ParamMouthOpenY: 1, ParamMouthLowerDown: 1, ParamMouthUpperUp: 0.4 }];
  const opts = { showMeshWireframe: false, showPivots: false, showBounds: false, head9AxisEnabled: true, backgroundStyle: 'transparent', zoom: 1, panX: 0, panY: 0 };
  const work = { ...base };
  const trans = poses.map((a, k) => { const b = poses[(k + 1) % poses.length];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [key, a[key] ?? base[key], b[key] ?? base[key]]); });
  const setFrame = (f) => { // precomputed so the harness allocates nothing per frame
    const t = (f % POSE_FRAMES) / POSE_FRAMES, e = t * t * (3 - 2 * t);
    for (const [key, a, b] of trans[Math.floor(f / POSE_FRAMES) % poses.length]) work[key] = a + (b - a) * e;
  };
  let frame = 0;
  const advance = () => { setFrame(frame++); simMs += 1000 / 60; };
  const step = () => { const fp = physics.update(1 / 60, work, physCfg, false); r.render(fp, opts); };
  const gcLog = []; // gc entries share realNow's clock; filter to the timed window afterwards
  const obs = HASHES_ONLY ? null : new PerformanceObserver((l) => { for (const e of l.getEntries()) gcLog.push([e.startTime, e.detail?.kind]); });
  obs?.observe({ entryTypes: ['gc'] });

  // Pass A: uninstrumented frame time (physics.update + render with no-op GL).
  for (let i = 0; i < WARMUP; i++) { advance(); step(); }
  if (!HASHES_ONLY) globalThis.gc?.();
  const h0 = process.memoryUsage().heapUsed, g0 = glCalls, frameMs = new Float64Array(FRAMES), tA = realNow();
  // FNV-1a over the Float32 bits of every deformed vertex, taken on the first frame that lands exactly on each pose.
  const poseHashes = new Array(poses.length).fill(null);
  const hashPose = () => {
    let h = 0x811c9dc5;
    for (const p of r.parts) {
      const u = new Uint32Array(p.deformedPositions.buffer, p.deformedPositions.byteOffset, p.deformedPositions.length);
      for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  for (let i = 0; i < FRAMES; i++) {
    advance(); const t = realNow(); step(); frameMs[i] = realNow() - t;
    const f = frame - 1, k = Math.floor(f / POSE_FRAMES) % poses.length;
    if (f % POSE_FRAMES === 0 && poseHashes[k] === null) poseHashes[k] = hashPose();
  }
  const tB = realNow(), h1 = process.memoryUsage().heapUsed, glPerFrame = (glCalls - g0) / FRAMES;
  const checksum = poseHashes.join('');
  if (HASHES_ONLY) {
    return { rig: rigSpec.id, parts: r.parts.length, verts, frames: FRAMES, checksum, glCallsPerFrame: glPerFrame, frame: stats(frameMs) };
  }
  globalThis.gc?.(); const hRetained = process.memoryUsage().heapUsed - h0;
  await new Promise((res) => setTimeout(res, 20));
  const inA = gcLog.filter(([t]) => t >= tA && t <= tB), gcA = { minor: inA.filter(([, k]) => k === 1).length, major: inA.filter(([, k]) => k !== 1).length };

  // Pass B: instrumented — time each deformPart call and the in-renderer kinematics prep.
  const callMs = new Float64Array(FRAMES * r.parts.length + 16), prepMs = new Float64Array(FRAMES), deformSum = new Float64Array(FRAMES);
  let nCalls = 0, cur = 0, fi = 0;
  const origDeform = r.deformPart, origPrep = r.prepareFrameKinematics;
  r.deformPart = function (...a) { const t = realNow(); origDeform.apply(this, a); const d = realNow() - t; callMs[nCalls++] = d; cur += d; };
  r.prepareFrameKinematics = function (...a) { const t = realNow(); origPrep.apply(this, a); prepMs[fi] += realNow() - t; };
  for (fi = 0; fi < FRAMES; fi++) { advance(); cur = 0; step(); deformSum[fi] = cur; }
  obs?.disconnect();
  return { rig: rigSpec.id, parts: r.parts.length, verts, frames: FRAMES, checksum, gc: globalThis.gc ? 'exposed' : 'unavailable',
    frame: stats(frameMs), deformCall: stats(callMs.subarray(0, nCalls)), deformPerFrame: stats(deformSum), prepPerFrame: stats(prepMs),
    callsPerFrame: nCalls / FRAMES, glCallsPerFrame: glPerFrame, heapDeltaPer1k: ((h1 - h0) / FRAMES) * 1000, retainedBytes: hRetained,
    gcPer1k: { minor: (gcA.minor / FRAMES) * 1000, major: (gcA.major / FRAMES) * 1000 } };
}

// ---------- parent: interleave runs x rigs in fresh processes ----------
async function parent() {
  const runs = Number(opt('runs', 3));
  const ids = opt('rigs', 'kuroha,langcore,seria').split(',');
  const specs = ids.map(packRig).filter(Boolean);
  specs.push(await syntheticRig());
  const bundlePath = await bundle();
  const self = fileURLToPath(import.meta.url);
  const results = {};
  try {
    for (let run = 0; run < runs; run++) for (const s of specs) {
      const p = spawnSync(process.execPath, ['--expose-gc', self, '--child', JSON.stringify(s), bundlePath, ...argv],
        { encoding: 'utf8', maxBuffer: 1 << 24 });
      if (p.status !== 0) throw new Error(`child ${s.id} failed:\n${p.stderr.split("\n").filter((l) => l.length < 400).slice(-12).join("\n")}`);
      (results[s.id] ??= []).push(JSON.parse(p.stdout.trim().split('\n').pop()));
    }
  } finally { fs.rmSync(bundlePath, { force: true }); }
  const med = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const timingKeys = HASHES_ONLY ? ['frame'] : ['frame', 'deformPerFrame', 'deformCall', 'prepPerFrame'];
  const summary = Object.entries(results).map(([rig, rs]) => ({
    rig, parts: rs[0].parts, verts: rs[0].verts, runs: rs.length, framesPerRun: rs[0].frames,
    ...(HASHES_ONLY ? {} : { callsPerFrame: rs[0].callsPerFrame, gc: rs[0].gc }),
    glCallsPerFrame: rs[0].glCallsPerFrame,
    poseHashes: rs[0].checksum.match(/.{8}/g), deterministic: rs.every((x) => x.checksum === rs[0].checksum) && !rs[0].checksum.includes('null'),
    ...Object.fromEntries(timingKeys.map((k) => [k, {
      avg: med(rs.map((x) => x[k].avg)), p50: med(rs.map((x) => x[k].p50)), p95: med(rs.map((x) => x[k].p95)), p99: med(rs.map((x) => x[k].p99)),
      p50Min: Math.min(...rs.map((x) => x[k].p50)), p50Max: Math.max(...rs.map((x) => x[k].p50)) }])),
    ...(HASHES_ONLY ? {} : {
      heapDeltaPer1k: med(rs.map((x) => x.heapDeltaPer1k)), retainedBytes: med(rs.map((x) => x.retainedBytes)),
      gcMinorPer1k: med(rs.map((x) => x.gcPer1k.minor)), gcMajorPer1k: med(rs.map((x) => x.gcPer1k.major)),
    }),
  }));
  if (argv.includes('--json')) { console.log(JSON.stringify({ node: process.version, cpus: os.cpus().length, load: os.loadavg(), summary }, null, 2)); return; }
  const f = (x) => x.toFixed(3);
  console.log(`node ${process.version} | load ${os.loadavg().map((x) => x.toFixed(2)).join(' ')} | ${runs} runs x ${FRAMES} frames (warmup ${WARMUP}) | median of runs, [min-max p50]`);
  for (const s of summary) {
    const callsPart = HASHES_ONLY ? '' : `, ${s.callsPerFrame.toFixed(1)} deformPart/frame`;
    console.log(`\n${s.rig}: ${s.parts} parts, ${s.verts} verts${callsPart}, ${s.glCallsPerFrame.toFixed(0)} GL calls/frame, output ${s.deterministic ? 'identical' : 'DIFFERS'} across runs`);
    console.log(`  pose hashes     ${s.poseHashes.join(' ')}`);
    for (const k of timingKeys)
      console.log(`  ${k.padEnd(15)} avg ${f(s[k].avg)} p50 ${f(s[k].p50)} p95 ${f(s[k].p95)} p99 ${f(s[k].p99)} ms  [${f(s[k].p50Min)}-${f(s[k].p50Max)}]`);
    if (!HASHES_ONLY)
      console.log(`  heap +${(s.heapDeltaPer1k / 1024).toFixed(0)} KiB/1k frames, retained ${(s.retainedBytes / 1024).toFixed(0)} KiB, GC/1k frames minor ${s.gcMinorPer1k.toFixed(1)} major ${s.gcMajorPer1k.toFixed(1)} (gc ${s.gc})`);
  }
}

const ci = argv.indexOf('--child');
if (ci >= 0) {
  const res = await child(JSON.parse(argv[ci + 1]), argv[ci + 2]);
  process.stdout.write(`${JSON.stringify(res)}\n`);
  process.exit(0);
} else await parent();
