import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { sourceArchive } from './sourceArchive';
import { defineConfig, type Plugin, type ResolvedConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { syncMediapipeWasm } from '../scripts/mediapipeWasmSync.mjs';
import { filterDeploymentPacks } from '../scripts/deploy/optimize-dist.mjs';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { petBridgePlugin } from '../server/petBridgePlugin';
import { presenceDevPlugin } from '../server/presenceDevPlugin';
import { agentDriverPlugin } from '../server/agentDriverPlugin';
import { voiceDevPlugin } from '../server/voiceDevPlugin';
import { createVoiceLease } from '../server/voiceLease';
import { obsBridgePlugin } from '../server/obsBridgePlugin';

syncMediapipeWasm();
const sharedVoiceLease = createVoiceLease();

function deploymentPacks(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'filter-deployment-packs',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    writeBundle({ dir }) {
      const { root, publicDir, build, env } = config;
      if (!build.copyPublicDir || !publicDir || resolve(publicDir) !== resolve(root, 'public')) return;
      if (dir && resolve(dir) === resolve(root, 'dist')) filterDeploymentPacks(root, env.VITE_SHOW_DAFEIYU);
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    'import.meta.env.HAS_DEFAULT_MUSIC': JSON.stringify(existsSync('public/bgm/default.m4a')),
    'import.meta.env.HAS_SAR_ART': JSON.stringify(
      existsSync('public/sar-card/city.png') && existsSync('public/sar-card/pose.png')
    ),
  },
  plugins: [
    sourceArchive(),
    deploymentPacks(),
    react(),
    tailwindcss(),
    vtsIphoneBridgePlugin(),
    petBridgePlugin(),
    obsBridgePlugin(),
    presenceDevPlugin(),
    agentDriverPlugin(undefined, { voiceLease: sharedVoiceLease }),
    voiceDevPlugin({ mode: 'sim', maxDurationSec: 300, voiceLease: sharedVoiceLease, enableMemoryTools: true }),
  ],
  worker: {
    format: 'es',
  },
  server: {
    port: 5179,
    host: "127.0.0.1",
  },
});
