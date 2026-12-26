import test from 'node:test';
import assert from 'node:assert/strict';
import { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';

import { isMissingMicError, listMicDevices, requestMic } from '../src/engine/micDevice.ts';

const device = (kind, deviceId, label) => ({ kind, deviceId, label });

test('listMicDevices keeps real microphones and drops aliases, cameras and speakers', () => {
  assert.deepEqual(
    listMicDevices([
      device('audioinput', 'default', 'Default - USB Mic'),
      device('audioinput', 'communications', 'Communications - USB Mic'),
      device('audioinput', 'usb', 'USB Mic'),
      device('audioinput', 'built-in', 'Built-in Mic'),
      device('videoinput', 'cam', 'Webcam'),
      device('audiooutput', 'out', 'Speakers'),
    ]),
    [
      { id: 'usb', label: 'USB Mic' },
      { id: 'built-in', label: 'Built-in Mic' },
    ]
  );
});

test('listMicDevices is empty before the microphone is allowed', () => {
  assert.deepEqual(listMicDevices([device('audioinput', '', ''), device('audioinput', 'usb', '')]), []);
});

test('AudioLipSyncAnalyzer requests the microphone selected at start time', async () => {
  const requests = [];
  const stopRequest = new Error('stop after the request');
  class SilentAudioContext {
    state = 'running';
    close() {
      return Promise.resolve();
    }
  }
  let deviceId = '';
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: SilentAudioContext,
    getUserMedia: (constraints) =>
      requestMic(
        async (c) => {
          requests.push(c);
          throw stopRequest;
        },
        constraints,
        deviceId
      ),
  });
  await assert.rejects(analyzer.start(), stopRequest);
  deviceId = 'usb';
  await assert.rejects(analyzer.start(), stopRequest);
  assert.deepEqual(requests, [
    { audio: true, video: false },
    { audio: { deviceId: { exact: 'usb' } }, video: false },
  ]);
});

test('requestMic opens the system default when the chosen microphone is unplugged', async () => {
  const defaults = { audio: true, video: false };
  const stream = {};
  const opened = await requestMic(
    async (c) => {
      if (c !== defaults) throw Object.assign(new Error('missing'), { name: 'OverconstrainedError' });
      return stream;
    },
    defaults,
    'unplugged'
  );
  assert.equal(opened, stream);
});

test('requestMic does not ask again when the user denies the microphone', async () => {
  let asked = 0;
  const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
  await assert.rejects(
    requestMic(
      async () => {
        asked += 1;
        throw denied;
      },
      { audio: true, video: false },
      'usb'
    ),
    denied
  );
  assert.equal(asked, 1);
});

test('only missing devices qualify for default-microphone fallback', () => {
  for (const name of ['NotFoundError', 'OverconstrainedError']) {
    assert.equal(isMissingMicError(new DOMException('', name)), true);
  }
  for (const name of ['NotAllowedError', 'NotReadableError', 'AbortError', 'InvalidStateError']) {
    assert.equal(isMissingMicError(new DOMException('', name)), false);
  }
});
