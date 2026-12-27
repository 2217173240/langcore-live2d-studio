import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AudioLipSyncAnalyzer } from 'banana-live2d-player/lipsync';
import ts from 'typescript';

/** Runs the real PetApp microphone callbacks against `scope` instead of a mounted component. */
function loadPetMicrophone(scope) {
  const source = readFileSync(new URL('../src/PetApp.tsx', import.meta.url), 'utf8');
  const app = ts.createSourceFile('PetApp.tsx', source, ts.ScriptTarget.Latest, true);
  const wanted = new Set(['handlePetAudioUnavailable', 'startPetAudio']);
  const statements = [];
  function visit(node) {
    if (ts.isVariableStatement(node) && wanted.has(node.declarationList.declarations[0].name.getText(app))) {
      statements.push(node.getText(app));
    }
    ts.forEachChild(node, visit);
  }
  visit(app);
  const { outputText } = ts.transpileModule(`${statements.join('\n')}\nreturn startPetAudio;`, {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
  });
  return new Function(...Object.keys(scope), outputText)(...Object.values(scope));
}

class FakeAudioContext {
  state = 'running';
  sampleRate = 48000;
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createAnalyser() {
    return { fftSize: 1024, frequencyBinCount: 512, connect() {}, disconnect() {} };
  }
  async close() {
    this.state = 'closed';
  }
}

function createPetMicrophone() {
  const tracks = [];
  const analyzer = new AudioLipSyncAnalyzer({
    audioContextCtor: FakeAudioContext,
    getUserMedia: async () => {
      const track = Object.assign(new EventTarget(), { readyState: 'live', stop() {} });
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  });
  const pet = { tracks, analyzer, statuses: [], toasts: [], sent: [] };
  const audioActiveRef = { current: false };
  pet.audioActiveRef = audioActiveRef;
  pet.start = loadPetMicrophone({
    useCallback: (fn) => fn,
    audioActiveRef,
    audioStartPromiseRef: { current: null },
    audioRef: { current: analyzer },
    setAudioActive: (active) => {
      audioActiveRef.current = active;
    },
    publishStatusRef: { current: (status) => pet.statuses.push(status) },
    showPetToast: (message) => pet.toasts.push(message),
    tRef: { current: { toastMicDenied: 'Microphone unavailable' } },
    socketRef: { current: { send: (message) => pet.sent.push(message) } },
    IDLE_TELEMETRY: { faceDetected: false },
  });
  return pet;
}

test('Pet turns microphone lip-sync off, tells the user and Studio, and can restart after the device is lost', async () => {
  const pet = createPetMicrophone();
  await pet.start();
  assert.equal(pet.audioActiveRef.current, true);

  pet.tracks[0].dispatchEvent(new Event('ended'));
  assert.equal(pet.analyzer.isRunning(), false);
  assert.equal(pet.audioActiveRef.current, false, 'tray and Studio must not keep showing the microphone as on');
  assert.deepEqual(pet.statuses, [{ audioActive: false }]);
  assert.deepEqual(pet.toasts, ['Microphone unavailable']);
  assert.equal(pet.sent.at(-1).telemetry.error, 'Microphone unavailable');

  await pet.start();
  assert.equal(pet.tracks.length, 2, 'one more click must reopen the microphone');
  assert.equal(pet.audioActiveRef.current, true);

  // The old track belongs to a finished session and must not stop the new one.
  pet.tracks[0].dispatchEvent(new Event('ended'));
  assert.equal(pet.audioActiveRef.current, true);
});

test('Pet stays silent when the user turns the microphone off', async () => {
  const pet = createPetMicrophone();
  await pet.start();
  pet.analyzer.stop();
  pet.tracks[0].dispatchEvent(new Event('ended'));
  assert.deepEqual(pet.toasts, []);
  assert.deepEqual(pet.sent, []);
});
