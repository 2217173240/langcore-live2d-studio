import { Server } from 'node:http';
import type { Plugin } from 'vite';
import { mountVoiceBridge, type VoiceOptions } from './voiceSession.ts';

// 仅在显式注册插件的本地开发服务器上开放，默认运行离线模拟。
export function voiceDevPlugin(options: VoiceOptions = { mode: 'sim', maxDurationSec: 300 }): Plugin {
  return {
    name: 'studio-loopback-voice',
    apply: 'serve',
    async configureServer(server) {
      if (server.config.mode !== 'development' || !['127.0.0.1', 'localhost', '::1'].includes(String(server.config.server.host)) ||
          !(server.httpServer instanceof Server)) return;
      try {
        const bridge = await mountVoiceBridge(server.httpServer, options);
        server.middlewares?.use((req, res, next) => {
          if (!bridge.handleHealth(req, res)) next();
        });
      } catch {
        server.config.logger?.warn('Voice bridge unavailable. Check the local development configuration.');
      }
    },
  };
}
