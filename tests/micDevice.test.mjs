import test from 'node:test';
import assert from 'node:assert/strict';

import { listMicDevices, requestMic } from '../src/engine/micDevice.ts';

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

test('an unplugged selection retries only the default and surfaces its failure', async () => {
  const defaults = { audio: true, video: false };
  for (const error of [
    new DOMException('', 'NotFoundError'),
    new DOMException('', 'OverconstrainedError'),
    Object.assign(new DOMException('', 'OverconstrainedError'), { constraint: 'deviceId' }),
  ]) {
    const attempts = [];
    const denied = new DOMException('', 'NotAllowedError');
    await assert.rejects(requestMic(async (constraints, selectedId) => {
      attempts.push({ constraints, selectedId });
      throw attempts.length === 1 ? error : denied;
    }, defaults, 'unplugged'), cause => cause === denied);
    assert.deepEqual(attempts, [
      { constraints: { audio: { deviceId: { exact: 'unplugged' } }, video: false }, selectedId: 'unplugged' },
      { constraints: { audio: true, video: false }, selectedId: '' },
    ]);
  }
});

test('permission, busy, cancellation and unrelated constraint errors never open another microphone', async () => {
  for (const error of [
    ...['NotAllowedError', 'NotReadableError', 'AbortError', 'InvalidStateError'].map(name => new DOMException('', name)),
    Object.assign(new DOMException('', 'OverconstrainedError'), { constraint: 'sampleRate' }),
  ]) {
    const attempts = [];
    await assert.rejects(requestMic(async (_constraints, selectedId) => {
      attempts.push(selectedId);
      throw error;
    }, { audio: true, video: false }, 'usb'), cause => cause === error);
    assert.deepEqual(attempts, ['usb'], error.name);
  }
});
