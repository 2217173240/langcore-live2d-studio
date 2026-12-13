import { cpSync, existsSync } from 'node:fs';
import { sourceArchive } from './sourceArchive';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { petBridgePlugin } from '../server/petBridgePlugin';
import { presenceDevPlugin } from '../server/presenceDevPlugin';
import { agentDriverPlugin } from '../server/agentDriverPlugin';
import { obsBridgePlugin } from '../server/obsBridgePlugin';

// The single-character ZIP omits the duplicate copy of the locked npm runtime.
if (!existsSync('public/mediapipe/wasm')) {
  cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe/wasm', { recursive: true });
}

export default defineConfig({
  base: './',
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
  server: {
    port: 5173,
    host: true,
  },
});
