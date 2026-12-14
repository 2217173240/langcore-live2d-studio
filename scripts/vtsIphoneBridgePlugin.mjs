import dgram from 'node:dgram';
import os from 'node:os';

const DEFAULT_IPHONE_PORT = 21412;
const PREFERRED_LISTEN_PORT = 11125;

function getLocalLanIps() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  const rank = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    if (ip.startsWith('198.18.') || ip.startsWith('169.254.')) return 9;
    return 5;
  };
  return ips.sort((a, b) => rank(a) - rank(b));
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65536) raw = raw.slice(0, 65536);
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function normalizeTrackingPayload(raw) {
  const faceFound = Boolean(raw.FaceFound ?? raw.faceFound ?? false);
  const rot = raw.Rotation ?? raw.rotation ?? { x: 0, y: 0, z: 0 };
  const pos = raw.Position ?? raw.position ?? { x: 0, y: 0, z: 0 };
  const eyeL = raw.EyeLeft ?? raw.eyeLeft ?? { x: 0, y: 0, z: 0 };
  const eyeR = raw.EyeRight ?? raw.eyeRight ?? { x: 0, y: 0, z: 0 };
  const hotkey = typeof (raw.Hotkey ?? raw.hotkey) === 'number' ? (raw.Hotkey ?? raw.hotkey) : -1;
  const timestamp = Number(raw.Timestamp ?? raw.timestamp ?? Date.now());

  const blendShapes = {};
  const rawBs = raw.BlendShapes ?? raw.blendShapes;
  if (Array.isArray(rawBs)) {
    for (const item of rawBs) {
      if (!item || typeof item.k !== 'string') continue;
      const key = item.k.charAt(0).toLowerCase() + item.k.slice(1);
      blendShapes[key] = Number(item.v) || 0;
    }
  } else if (rawBs && typeof rawBs === 'object') {
    for (const [k, v] of Object.entries(rawBs)) {
      const key = k.charAt(0).toLowerCase() + k.slice(1);
      blendShapes[key] = Number(v) || 0;
    }
  }

  return {
    timestamp,
    hotkey,
    faceFound,
    rotation: {
      x: Number(rot.x ?? rot.yaw ?? 0) || 0,
      y: Number(rot.y ?? rot.pitch ?? 0) || 0,
      z: Number(rot.z ?? rot.roll ?? 0) || 0,
    },
    position: {
      x: Number(pos.x ?? 0) || 0,
      y: Number(pos.y ?? 0) || 0,
      z: Number(pos.z ?? 0) || 0,
    },
    eyeLeft: {
      x: Number(eyeL.x ?? 0) || 0,
      y: Number(eyeL.y ?? 0) || 0,
      z: Number(eyeL.z ?? 0) || 0,
    },
    eyeRight: {
      x: Number(eyeR.x ?? 0) || 0,
      y: Number(eyeR.y ?? 0) || 0,
      z: Number(eyeR.z ?? 0) || 0,
    },
    blendShapes,
  };
}

export function createBridgeController(deps = {}) {
  const createSocket = deps.createSocket ?? ((type) => dgram.createSocket(type));
  const setIntervalImpl = deps.setInterval ?? setInterval;
  const clearIntervalImpl = deps.clearInterval ?? clearInterval;
  const now = deps.now ?? (() => Date.now());
  const getLanIps = deps.getLocalLanIps ?? getLocalLanIps;

  let udpSocket = null;
  let pendingSocketPromise = null;
  let listenPort = 0;
  let keepaliveTimer = null;
  let statusTimer = null;
  let connectionSeq = 0;
  let closed = false;

  let connected = false;
  let iphoneIp = '';
  let iphonePort = DEFAULT_IPHONE_PORT;
  let lastPacketAt = 0;
  let packetsInWindow = 0;
  let pps = 0;
  let lastError = null;

  const sseClients = new Map();

  let controlState = {
    characterId: 'langcore',
    expressionId: 'default',
    partVisibility: {},
    calibrateSeq: 0,
    trackingConfig: null,
  };

  function getStatus() {
    const ts = now();
    const receiving = connected && lastPacketAt > 0 && ts - lastPacketAt < 1800;
    return {
      connected,
      receiving,
      iphoneIp,
      iphonePort,
      listenPort,
      pps: receiving ? pps : 0,
      pcIps: getLanIps(),
      lastError,
      controlState,
    };
  }

  function removeSseClient(res) {
    const heartbeat = sseClients.get(res);
    if (heartbeat) {
      clearIntervalImpl(heartbeat);
    }
    sseClients.delete(res);
  }

  function broadcastEvent(eventName, payload) {
    if (sseClients.size === 0) return;
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...sseClients.keys()]) {
      try {
        res.write(msg);
      } catch {
        removeSseClient(res);
      }
    }
  }

  function ensureUdpSocket() {
    if (closed) {
      return Promise.reject(new Error('BRIDGE_CLOSED'));
    }
    if (udpSocket && listenPort > 0) {
      return Promise.resolve(listenPort);
    }
    if (pendingSocketPromise) {
      return pendingSocketPromise;
    }
    pendingSocketPromise = new Promise((resolve, reject) => {
      const tryBind = (portToBind, allowFallback) => {
        const sock = createSocket('udp4');
        let bound = false;

        sock.on('message', (msg) => {
          if (!connected || sock !== udpSocket) return;
          try {
            const parsed = JSON.parse(msg.toString('utf8'));
            const normalized = normalizeTrackingPayload(parsed);
            lastPacketAt = now();
            packetsInWindow++;
            lastError = null;
            broadcastEvent('tracking', { ...normalized, pps });
          } catch {
            // Ignore malformed packets
          }
        });

        sock.on('error', (err) => {
          if (!bound && allowFallback && err.code === 'EADDRINUSE') {
            try {
              sock.close();
            } catch {
              // ignore
            }
            if (closed) {
              pendingSocketPromise = null;
              reject(new Error('BRIDGE_CLOSED'));
              return;
            }
            tryBind(0, false);
            return;
          }
          if (!bound) {
            try {
              sock.close();
            } catch {
              // ignore
            }
            pendingSocketPromise = null;
            reject(err);
            if (!closed) {
              lastError = err.message;
              broadcastEvent('status', getStatus());
            }
            return;
          }
          if (!closed && sock === udpSocket) {
            lastError = err.message;
            broadcastEvent('status', getStatus());
          }
        });

        sock.bind(portToBind, '0.0.0.0', () => {
          bound = true;
          pendingSocketPromise = null;
          if (closed) {
            try {
              sock.close();
            } catch {
              // ignore
            }
            reject(new Error('BRIDGE_CLOSED'));
            return;
          }
          udpSocket = sock;
          listenPort = sock.address().port;
          resolve(listenPort);
        });
      };

      tryBind(PREFERRED_LISTEN_PORT, true);
    });
    return pendingSocketPromise;
  }

  function sendKeepalive() {
    if (!connected || !udpSocket || !iphoneIp || listenPort <= 0) return;
    const sendSeq = connectionSeq;
    const reqPayload = JSON.stringify({
      messageType: 'iOSTrackingDataRequest',
      time: 4.5,
      sentBy: 'LangCoreLive2DStudio',
      ports: [listenPort],
    });
    const buf = Buffer.from(reqPayload, 'ascii');
    udpSocket.send(buf, 0, buf.length, iphonePort, iphoneIp, (err) => {
      if (err && connected && sendSeq === connectionSeq) {
        lastError = err.message;
      }
    });
  }

  async function connect(ip, port = DEFAULT_IPHONE_PORT) {
    const cleanIp = String(ip || '').trim();
    const parts = cleanIp.split('.');
    const validIpv4 =
      parts.length === 4 &&
      parts.every((seg) => /^\d{1,3}$/.test(seg) && Number(seg) >= 0 && Number(seg) <= 255);
    if (!validIpv4) {
      throw new Error('INVALID_IPV4');
    }
    const cleanPort = Number(port) || DEFAULT_IPHONE_PORT;
    const seq = ++connectionSeq;
    await ensureUdpSocket();
    if (closed || seq !== connectionSeq) {
      return getStatus();
    }

    iphoneIp = cleanIp;
    iphonePort = Math.max(1, Math.min(65535, cleanPort));
    connected = true;
    lastPacketAt = 0;
    packetsInWindow = 0;
    pps = 0;
    lastError = null;

    if (keepaliveTimer) clearIntervalImpl(keepaliveTimer);
    sendKeepalive();
    keepaliveTimer = setIntervalImpl(sendKeepalive, 1000);

    if (statusTimer) clearIntervalImpl(statusTimer);
    statusTimer = setIntervalImpl(() => {
      if (!connected) return;
      pps = packetsInWindow;
      packetsInWindow = 0;
      broadcastEvent('status', getStatus());
    }, 1000);

    const st = getStatus();
    broadcastEvent('status', st);
    return st;
  }

  function disconnect() {
    connectionSeq++;
    connected = false;
    if (keepaliveTimer) {
      clearIntervalImpl(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (statusTimer) {
      clearIntervalImpl(statusTimer);
      statusTimer = null;
    }
    lastPacketAt = 0;
    pps = 0;
    packetsInWindow = 0;
    lastError = null;
    const st = getStatus();
    broadcastEvent('status', st);
    return st;
  }

  function updateControl(patch) {
    if (patch && typeof patch === 'object') {
      const mergedPartVisibility =
        patch.partVisibility && typeof patch.partVisibility === 'object'
          ? { ...controlState.partVisibility, ...patch.partVisibility }
          : controlState.partVisibility;
      controlState = {
        ...controlState,
        ...patch,
        partVisibility: mergedPartVisibility,
      };
      broadcastEvent('control', controlState);
    }
    return controlState;
  }

  function middleware(req, res, next) {
    const urlPath = (req.url || '').split('?')[0];
    if (!urlPath.startsWith('/api/iphone/')) {
      next();
      return;
    }

    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

    if (urlPath === '/api/iphone/status' && req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(getStatus()));
      return;
    }

    if (urlPath === '/api/iphone/connect' && req.method === 'POST') {
      readJsonBody(req).then(async (body) => {
        try {
          const st = await connect(body.ip, body.port);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: true, status: st }));
        } catch (err) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
        }
      });
      return;
    }

    if (urlPath === '/api/iphone/disconnect' && req.method === 'POST') {
      const st = disconnect();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true, status: st }));
      return;
    }

    if (urlPath === '/api/iphone/control' && req.method === 'POST') {
      readJsonBody(req).then((body) => {
        const nextCtrl = updateControl(body);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: true, controlState: nextCtrl }));
      });
      return;
    }

    if (urlPath === '/api/iphone/stream' && req.method === 'GET') {
      if (closed) {
        res.statusCode = 503;
        res.end('Bridge closed');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      if (req.socket && typeof req.socket.setNoDelay === 'function') {
        req.socket.setNoDelay(true);
      }
      if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
      }
      const heartbeat = setIntervalImpl(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          removeSseClient(res);
        }
      }, 15000);
      sseClients.set(res, heartbeat);
      try {
        res.write(`event: status\ndata: ${JSON.stringify(getStatus())}\n\n`);
        res.write(`event: control\ndata: ${JSON.stringify(controlState)}\n\n`);
      } catch {
        removeSseClient(res);
        return;
      }

      const cleanup = () => removeSseClient(res);
      req.on('close', cleanup);
      if (typeof res.on === 'function') {
        res.on('close', cleanup);
      }
      return;
    }

    res.statusCode = 404;
    res.end('Not found');
  }

  function close() {
    closed = true;
    pendingSocketPromise = null;
    disconnect();
    if (udpSocket) {
      try {
        udpSocket.close();
      } catch {
        // ignore
      }
      udpSocket = null;
      listenPort = 0;
    }
    for (const res of [...sseClients.keys()]) {
      removeSseClient(res);
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  }

  return { middleware, close, connect, disconnect, getStatus };
}

export function vtsIphoneBridgePlugin() {
  const bridge = createBridgeController();
  return {
    name: 'vts-iphone-udp-bridge',
    configureServer(server) {
      server.middlewares.use(bridge.middleware);
      server.httpServer?.once('close', () => bridge.close());
    },
    configurePreviewServer(server) {
      server.middlewares.use(bridge.middleware);
      server.httpServer?.once('close', () => bridge.close());
    },
  };
}
