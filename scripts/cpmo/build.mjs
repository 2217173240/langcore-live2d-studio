// SPDX-License-Identifier: AGPL-3.0-only
// Build under an isolated directory. No writes in either source checkout.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const pin = '156932f8790d90b445ed374a42436170db17ccaf534a4a068a2041c3102d3982';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, maxBuffer: 16777216 });
export const mcpEntry = (webPort, driverPort) => ({
  name: 'body', enabled: true, label: 'Live2D', command: process.execPath,
  args: [join(root,'scripts/agent-mcp-server.mjs'), '--body', 'http://127.0.0.1:' + webPort, String(driverPort)],
});

// The evaluation pack stays byte-identical to the original, including credits.
// Verify the same bytes in a Git checkout and the standalone Studio source ZIP.
function installPrivatePack(web) {
  const roles = join(web, 'public/pet/role-packages');
  const pack = readFileSync(join(root, 'src/characters/langcore/pack.json'));
  const { id, creator, license, rig } = JSON.parse(pack);
  const manifest = readFileSync(join(root,'public/model/rig.json'));
  const files = ['NOTICE.txt','avatar.png','rig.json',...JSON.parse(manifest).parts.map(({src}) => {
    assert(/^\.\/model\/parts\/[\w-]+\.(png|webp)$/.test(src));
    return src.slice('./model/'.length);
  })];
  const assets = [['pack.json', pack], ...files.map(name => [name, readFileSync(join(root,'public/model',name))])];
  const digest = createHash('sha256');
  for (const [, bytes] of assets) digest.update(createHash('sha256').update(bytes).digest());
  assert.equal(digest.digest('hex'), '2973cafd60703ccfccf2fee97a8949188f9ceb9d40f8b9202748c5fe919e98f0',
    'Expected the original evaluation role, textures and notice from 33aab0c');
  const target = join(roles, id);
  mkdirSync(target);
  mkdirSync(join(target, 'parts'));
  for (const [file, bytes] of assets) writeFileSync(join(target,file), bytes);
  const index = join(roles,'index.json');
  const data = JSON.parse(readFileSync(index));
  assert(!data.roles.some(r => r.id === id));
  data.roles.push({ id, name:'语核酱 · Yuhe-chan', author:creator.name, license, version:'1',
    renderer:'custom', custom:{ adapter:'banana', model:rig } });
  writeFileSync(index, JSON.stringify(data));
}

function replace(file, marker, replacement) {
  const source = readFileSync(file,'utf8');
  assert.equal(source.split(marker).length, 2, 'Host contract changed: ' + file);
  writeFileSync(file, source.replace(marker, replacement));
}

export async function buildPet(host, driverPort = 46793, diagnostics = false) {
  assert.equal(git(host,'rev-parse','HEAD').toString().trim(), pin, 'Use the pinned renderer-contract checkout');
  assert.equal(git(host,'status','--porcelain','--','apps/admin-web','tsconfig.base.json').length, 0, 'Use clean host sources');
  assert(Number.isInteger(driverPort) && driverPort >= 1024 && driverPort <= 65535);
  const dir = mkdtempSync(join(tmpdir(), 'private-banana-'));
  const source = resolve(host,'apps/admin-web');
  const web = join(dir, 'apps/admin-web');
  mkdirSync(web, { recursive:true });
  for (const name of ['src','public','index.html','pet.html','overlay.html','package.json','tsconfig.json','vite.config.ts']) {
    cpSync(join(source,name),join(web,name),{recursive:true});
  }
  cpSync(join(host,'tsconfig.base.json'),join(dir,'tsconfig.base.json'));
  symlinkSync(join(source,'node_modules'),join(web,'node_modules'),'dir');
  installPrivatePack(web);
  // Upstream's unbundled Cubism vendor files are absent in the public checkout.
  for (const vendor of ['live2dcubismcore.min.js','live2d.min.js']) {
    replace(join(web,'pet.html'), `    <script src="/pet/vendor/${vendor}"></script>`, '');
  }
  const src = join(web,'src');
  const live = join(src,'pet/live2d');
  const result = await build({
    root, configFile:false, logLevel:'error', publicDir:false,
    build:{lib:{entry:join(root,'src/cpmo/stage.ts'), formats:['es'],fileName:'banana'},
      write:false, minify:false, rollupOptions:{output:{inlineDynamicImports:true}}},
  });
  const output = result[0].output;
  assert.equal(output.length, 1);
  writeFileSync(join(live,'banana.js'),output[0].code);
  writeFileSync(join(live,'banana.d.ts'),`
import type { PetStageContract, PetStageHost } from './stage-contract';
export function createStage(host: PetStageHost, bridge: {driverUrl:string; beforeFrame(playing:boolean):void; dispose():void}): PetStageContract & {
  update(snapshot: {active:boolean; muted:boolean; playing:boolean; running:number; pendingPermission:boolean;
    result?:'done'|'failed'|'cancelled'; activity?:'progress'|'tool_call'|'tool_result'|'control'; interrupt:boolean}): void;
  sendObservation(observation: unknown): void;
  inspect(): unknown;
};
`);
  const local = name => fileURLToPath(new URL(name, import.meta.url));
  cpSync(local('playout.ts'),join(src,'utils/playout.ts'));
  cpSync(local('bind.ts'),join(live,'bind.ts'));
  replace(join(live,'bind.ts'),'__BODY_PORT__',String(driverPort));
  if (diagnostics) replace(join(live,'bind.ts'),'  return stage;',`
  Object.assign(window, { inspectBody: () => ({ ...stage.inspect() as object, playout:getBodyPlayout(),
    rms:host.getPlaybackLevel(), connected:sessions.getState().status, active:sessions.getState().session?.active }) });
  signal.addEventListener('abort', () => { Reflect.deleteProperty(window, 'inspectBody'); });
  return stage;`);
  replace(join(live,'stage-registry.ts'),"  // ['example', async (host) => (await import('./example-stage')).createStage(host)],",
    "  ['banana', async (host) => (await import('./bind')).attach(host)],");

  // Small local host taps. Reuse the already parsed events, actual player and
  // its gate, including the native interrupt, error and reconnect paths.
  const session = join(src,'pet/session.ts');
  replace(session,'current.onopen = () => {',`current.onopen = () => {
      if (!stopped && socket === current) window.dispatchEvent(new Event('pet:admin-open'));`);
  replace(session,"else if (frame.kind === 'delegation') useInteractionSessionStore.getState().applyTaskStatus(frame.event);",`else if (frame.kind === 'delegation') {
        useInteractionSessionStore.getState().applyTaskStatus(frame.event);
        if (!stopped && socket === current) window.dispatchEvent(new CustomEvent('pet:task', {detail: frame.event}));
      }`);
  const audio = join(src,'utils/audio.ts');
  replace(audio,'export class PcmPlayer {',`import { createPlayoutClock } from './playout';
export class PcmPlayer {
  private readonly clock = createPlayoutClock();
  playout() {
    const frame = this.clock.read(this.context?.currentTime ?? 0);
    return { ...frame, playing: frame.playing && this.context?.state === 'running' && this.isPlaying() };
  }`);
  replace(audio,'source.start(startAt);',`source.start(startAt);
    this.clock.read(context.currentTime);
    this.clock.schedule(startAt, buffer.duration, turn);`);
  replace(audio,'this.playing.clear();',`this.playing.clear();
    if (hadPending) {
      this.clock.clear(this.context?.currentTime ?? 0);
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('pet:playout-cut'));
    }`);
  replace(join(src,'store/interactionSession.ts'),'export function getPlaybackLevel(): number {',`export function getBodyPlayout() { return player?.playout(); }
export function getPlaybackLevel(): number {`);
  for (const args of [['tsc','--noEmit'],['vite','build','--logLevel','error']]) {
    execFileSync(join(source,'node_modules/.bin',args[0]),args.slice(1),{ cwd:web,stdio:'inherit' });
  }
  return { dir, webDist:join(web,'dist') };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert(process.argv[2], 'Usage: node scripts/cpmo/build.mjs /path/to/pinned-host');
  const { webDist } = await buildPet(process.argv[2]);
  console.log('Private local CPM_WEB_DIST:',webDist);
  console.log('MCP servers entry for port 46300:',JSON.stringify(mcpEntry(46300,46793)));
}
