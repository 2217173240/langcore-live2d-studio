import { defineConfig } from 'vite';
import { characterPreload } from './characterPreload';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { petBridgePlugin } from '../server/petBridgePlugin';
import { presenceDevPlugin } from '../server/presenceDevPlugin';
import { agentDriverPlugin } from '../server/agentDriverPlugin';
import { obsBridgePlugin } from '../server/obsBridgePlugin';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    characterPreload(),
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
