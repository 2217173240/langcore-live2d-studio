import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createBridgeController } from '../scripts/vtsIphoneBridgePlugin.mjs';

function makeMockUdpSocket() {
  const sock = new EventEmitter();
  sock.sent = [];
  sock.closed = false;
  sock.bind = (port, _host, cb) => {
    sock._port = port || 11125;
    queueMicrotask(() => cb?.());
  };
  sock.address = () => ({ port: sock._port });
  sock.send = (buf, offset, length, port, ip, cb) => {
    sock.sent.push({ payload: buf.subarray(offset, offset + length).toString('utf8'), port, ip });
    cb?.(null);
  };
  sock.close = () => {
    sock.closed = true;
  };
  return sock;
}

test('VTS iPhone bridge ignores reflected iOSTrackingDataRequest keepalives while accepting real tracking packets', async () => {
  const sock = makeMockUdpSocket();
  let clock = 1000;
  const controller = createBridgeController({
    createSocket: () => sock,
    now: () => clock,
  });

  const events = [];
  const req = Object.assign(new EventEmitter(), {
    method: 'GET',
    url: '/api/iphone/stream',
    headers: { host: '127.0.0.1:5173' },
  });
  const res = new EventEmitter();
  res.setHeader = () => {};
  res.writeHead = () => {};
  res.write = (chunk) => {
    events.push(String(chunk));
  };
  res.end = () => {};

  try {
    controller.middleware(req, res, () => {});
    await controller.connect('127.0.0.1', 21412);
    assert.ok(sock.sent.length >= 1, 'connect should send initial iOSTrackingDataRequest keepalive');
    const keepalivePayload = sock.sent[0].payload;
    assert.equal(JSON.parse(keepalivePayload).messageType, 'iOSTrackingDataRequest');

    // Reflect the exact keepalive request back from the connected IP (loopback scenario).
    clock = 1500;
    sock.emit('message', Buffer.from(keepalivePayload, 'utf8'), { address: '127.0.0.1', port: 21412 });

    const trackingEventsAfterKeepalive = events.filter((e) => e.startsWith('event: tracking\n'));
    assert.equal(trackingEventsAfterKeepalive.length, 0, 'reflected keepalive must not emit tracking SSE');
    assert.equal(controller.getStatus().receiving, false, 'reflected keepalive must not mark receiving=true');

    // Real tracking data from the same IP must still be processed and broadcast.
    clock = 2000;
    const realPacket = JSON.stringify({
      FaceFound: true,
      Rotation: { x: 10, y: -5, z: 2 },
      BlendShapes: [{ k: 'EyeBlinkLeft', v: 0.5 }],
    });
    sock.emit('message', Buffer.from(realPacket, 'utf8'), { address: '127.0.0.1', port: 21412 });

    const trackingEventsAfterReal = events.filter((e) => e.startsWith('event: tracking\n'));
    assert.equal(trackingEventsAfterReal.length, 1, 'real tracking payload should emit tracking SSE');
    assert.equal(controller.getStatus().receiving, true, 'real tracking payload should mark receiving=true');
  } finally {
    controller.close();
  }
});
