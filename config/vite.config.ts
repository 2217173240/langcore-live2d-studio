import { existsSync } from 'node:fs';
import { sourceArchive } from './sourceArchive';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { syncMediapipeWasm } from '../scripts/mediapipeWasmSync.mjs';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { petBridgePlugin } from '../server/petBridgePlugin';
import { presenceDevPlugin } from '../server/presenceDevPlugin';
import { agentDriverPlugin } from '../server/agentDriverPlugin';
import { obsBridgePlugin } from '../server/obsBridgePlugin';

syncMediapipeWasm();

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
    react(),
    tailwindcss(),
    vtsIphoneBridgePlugin(),
    petBridgePlugin(),
    obsBridgePlugin(),
    presenceDevPlugin(),
    agentDriverPlugin(),
  ],
  worker: {
    format: 'es',
  },
  server: {
    port: 5179,
    host: "127.0.0.1",
  },
});
