import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, loadavg, platform, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: args } = parseArgs({ options: {
  base: {type:'string'}, candidate: {type:'string', default:'.'}, out: {type:'string'},
  verify: {type:'boolean'}, uncapped: {type:'boolean'}, runtime: {type:'boolean'}, sync: {type:'boolean'},
  cadence: {type:'boolean'},
  frames: {type:'string'}, pairs: {type:'string'}, quick: {type:'boolean'}, live: {type:'boolean'},
  size: {type:'string', default:'1920x1080'}, mode: {type:'string', default:'mixed'},
  parts: {type:'string'}, pack: {type:'string'}, catalog: {type:'string'},
}});
const positive = (x) => {
  const n = Number(x);
  assert.ok(Number.isSafeInteger(n) && n > 0, 'Expected a positive integer: ' + x);
  return n;
};
const [width, height] = args.size.split('x').map(positive);
assert.equal(args.size, width + 'x' + height);
assert.ok(['mixed','idle','blink','static'].includes(args.mode));
assert.ok(!args.pack || !args.parts, 'Use --parts or --pack');
assert.ok(!args.uncapped || args.live, '--uncapped requires --live');
assert.ok(!args.verify || (args.base && !args.live), '--verify needs a baseline and a fixed clock');
assert.ok(!args.cadence || args.verify, '--cadence requires --verify');
assert.ok(args.out && !existsSync(args.out), 'Pass a new filename with --out');
const frames = positive(args.frames ?? (args.quick ? 120 : 3600));
const pairs = positive(args.pairs ?? (args.quick ? 1 : 5));
const warmup = args.quick ? 30 : 120;
const target = args.parts === 'all' ? Infinity : positive(args.parts ?? 1);
const candidate = resolve(args.candidate);
const roots = args.base ? [resolve(args.base), candidate] : [candidate];
const sha = b => createHash('sha256').update(b).digest('hex');
const json = p => JSON.parse(readFileSync(p, 'utf8'));
const here = dirname(fileURLToPath(import.meta.url));

// 两版使用同一份基线绑定与贴图，以便把引擎变化和素材变化分开测量。
const catalogRoot = args.catalog ? resolve(args.catalog) : roots[0];
const source = join(catalogRoot, 'src/characters');
const publicDir = join(catalogRoot, 'public');
const packs = [];
const images = new Map();
let parts = 0;
const catalog = readdirSync(source, {withFileTypes:true})
  .filter(entry => entry.isDirectory() && existsSync(join(source, entry.name, 'pack.json')))
  .map(entry => json(join(source, entry.name, 'pack.json')))
  .filter(pack => !args.pack || args.pack === pack.id)
  .sort((a,b) => a.order - b.order || a.id.localeCompare(b.id, 'en'));
for (const pack of catalog) {
  const rig = json(join(publicDir, pack.assetBase, pack.rig || 'rig.json'));
  for (const {src} of rig.parts) {
    assert.match(src, /^\.\/(?:model|characters)\/[^?]*\.png$/);
    const file = resolve(publicDir, src);
    assert.ok(file.startsWith(publicDir + (process.platform === 'win32' ? '\\' : '/')));
    images.set(src.slice(1), readFileSync(file));
  }
  packs.push({pack, rig});
  parts += rig.parts.length;
  if (parts >= target) break;
}
assert.ok(packs.length && (target === Infinity || parts >= target), 'Missing pack or insufficient distinct parts');
assert.equal(new Set(packs.map(p => p.pack.id)).size, packs.length);
const packIds = packs.map(p => p.pack.id);
const inputs = sha(JSON.stringify(packs) + [...images.values()].map(sha).join(''));
const {build, version} = createRequire(join(candidate, 'package.json'))('esbuild');
const bundles = await Promise.all(roots.map(async root => {
  const result = await build({
    entryPoints: [join(here, 'stage.js')], absWorkingDir:root, bundle:true, minify:true,
    alias:{'@studio':join(root,'src'),'@inputs':join(roots[0],'src')},
    platform:'browser', target:'es2022', write:false,
    define:{'process.env.NODE_ENV':'"production"'},
  });
  return result.outputFiles[0].contents;
}));
const { chromium } = await import(process.env.PLAYWRIGHT_ENTRY
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const flags = ['--enable-webgl'];
if (args.uncapped) flags.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
if (platform() === 'darwin') flags.push('--use-gl=angle','--use-angle=metal');
if (packs.length > 12) flags.push('--max-active-webgl-contexts=' + (packs.length + 4));
const runs = [];
const profiles = [];
const system = {node:process.version, esbuild:version, platform:platform(), release:release(),
  cpu:cpus()[0]?.model, cores:cpus().length, totalmem:totalmem(), initialLoad:loadavg(), flags};
const config = {width,height,mode:args.mode,frames,warmup,pairs,stepHz:args.live?'rAF':60,parts,packIds,inputs,
  uncapped:!!args.uncapped, runtime:!!args.runtime, sync:!!args.sync,
  scope:packs.length === 1 ? 'single rig' : 'distinct rigs tiled in one viewport',
  bundles:bundles.map(sha), harness:sha(Buffer.concat(['stage.js','run.mjs'].map(f=>readFileSync(join(here,f)))))};
const errors = [];
const server = createServer((req,res) => {
  const key = decodeURI(new URL(req.url,'http://127.0.0.1').pathname);
  if (key === '/') {
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><link rel="icon" href="data:,"><body style="margin:0">');
  } else if (images.has(key)) {
    res.setHeader('Content-Type','image/png');
    res.end(images.get(key));
  } else {
    res.writeHead(404).end();
  }
});
const browser = await chromium.launch({headless:true,args:flags});
system.browser = browser.version();
async function measure(side, profiling) {
  const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => {if(!r.ok())errors.push([r.url(),r.status()]);});
  page.on('requestfailed', r => errors.push([r.url(),r.failure()?.errorText]));
  try {
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.addScriptTag({content:Buffer.from(bundles[side]).toString()});
    if (args.verify) {
      const hashes = await page.evaluate(opts => window.verifyPoses(opts), {
        packs, width, height, runtime:!!args.runtime, cadence:!!args.cadence,
      });
      assert.deepEqual(errors, []);
      return hashes;
    }
    const run = await page.evaluate(opts => window.runStage(opts), {
      packs,width,height,warmup,mode:args.mode,profile:profiling,frames:profiling ? 120 : frames,
      live:!profiling && args.live, runtime:!!args.runtime, sync:!profiling && !!args.sync,
    });
    assert.deepEqual(errors, []);
    assert.equal(run.tiles.reduce((a,b) => a+b.w*b.h,0),width*height);
    assert.equal(run.tiles.reduce((a,b) => a+b.parts,0),parts);
    assert.deepEqual(run.tiles.map(t=>t.id),packIds);
    assert.ok(run.elapsedMs > 0 && run.frames === (profiling ? 120 : frames));
    if (profiles.length) assert.equal(profiles[0].gpu,run.gpu);
    if (profiling) {
      run.totals = Object.fromEntries(Object.keys(run.tiles[0].counts)
        .map(key => [key,run.tiles.reduce((n,t)=>n+t.counts[key],0)]));
    }
    return {side:roots.length===2 && side===0?'base':'candidate',load:loadavg(),...run};
  } finally {
    await page.close();
  }
}

try {
  await new Promise((ok,fail) => server.once('error',fail).listen(0,'127.0.0.1',ok));
  console.log(config.scope,packIds,parts,'parts',args.size,'load',system.initialLoad);
  if (args.verify) {
    const {rows:base, pacing:oldPacing} = await measure(0);
    const {rows:candidate, pacing:newPacing} = await measure(1);
    const mismatch = base.filter((r, i) => r.id !== candidate[i]?.id || r.sha256 !== candidate[i].sha256);
    const summary = { checked: base.length, mismatches: mismatch.map(r => r.id) };
    console.log(summary);
    const verification = { width, height, inputs, packIds, parts, runtime:!!args.runtime, bundles: config.bundles, harness: config.harness };
    const cadence = args.cadence ? {base:oldPacing, candidate:newPacing} : undefined;
    writeFileSync(args.out, JSON.stringify({system, verification, summary, base, candidate, cadence}) + '\n', {flag:'wx'});
    assert.equal(candidate.length, base.length);
    assert.deepEqual(summary.mismatches, []);
    if (cadence) {
      assert.ok(newPacing.length, '--cadence needs a rig with at least 128 parts');
      for (const [index, run] of newPacing.entries()) {
        assert.ok(run.created > 0 && run.created === run.deleted);
        assert.deepEqual(run.frames.map(r=>r.sha256), oldPacing[index].frames.map(r=>r.sha256));
        assert.ok(run.frames.some(frame => frame.dt === 8 && frame.flushes > 0),
          'Fast submission was not exercised on this GPU');
        assert.equal(run.frames[14].flushes, 0);
      }
    }
  } else {
    for (const side of roots.keys()) {
      const profile = await measure(side,true);
      profiles.push(profile);
      console.log(profile.side,profile.gpu,'120-frame profile',profile.totals);
    }
    for (let pair=1;pair<=pairs;pair++) {
      for (const side of pair % 2 ? roots.keys() : [...roots.keys()].reverse()) {
        const run=await measure(side,false);
        runs.push({pair,...run});
        console.log(pair,run.side,frames,'frames',run.elapsedMs.toFixed(2),'ms',
          run.rAF ? 'rAF ' + run.rAF.callbacksHz.toFixed(2) + ' Hz' : '');
      }
    }
    const summary = {};
    for (const {side} of profiles) {
      const ms = runs.filter(r=>r.side===side).map(r=>r.elapsedMs).sort((a,b)=>a-b);
      const median = (ms[Math.floor((pairs-1)/2)] + ms[Math.floor(pairs/2)])/2;
      const timing = {medianMs:median,rangeMs:[ms[0],ms.at(-1)]};
      timing.completedFramesPerSecond = frames*1000/median;
      if (args.live) {
        const samples = runs.filter(r=>r.side===side).map(r=>r.rAF);
        timing.lowestCallbacksHz = Math.min(...samples.map(s=>s.callbacksHz));
        timing.worstP99ms = Math.max(...samples.map(s=>s.p99ms));
      } else timing.offlineFramesPerSecond = frames*1000/median;
      summary[side] = timing;
    }
    if (roots.length===2 && !args.live) summary.elapsedRatio = summary.base.medianMs/summary.candidate.medianMs;
    console.log(summary);
    writeFileSync(args.out,JSON.stringify({system,config,summary,errors,profiles,runs},null,2)+'\n',{flag:'wx'});
  }
} finally {
  await browser.close();
  server.close();
}
