import { Server } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
        const memoryPath = options.memoryPath !== undefined ? options.memoryPath :
          (process.env.LIVE2D_COMPANION_MEMORY_PATH || (process.env.NODE_ENV === 'test' ? null :
            join(homedir(), '.langcore-live2d-studio', 'companion-memory.json')));
        const bridge = await mountVoiceBridge(server.httpServer, { ...options, memoryPath });
        server.middlewares?.use((req, res, next) => {
          if (!req.url?.startsWith('/api/voice/') || !bridge.handleHttp(req, res)) next();
        });
      } catch {
        server.config.logger?.warn('Voice bridge unavailable. Check the local development configuration.');
      }
    },
  };
}
