import assert from 'node:assert/strict';
import { browserTest } from '../helpers/browser.mjs';

browserTest('Pet reports microphone loss to Studio, recovers, and ignores late events from a stopped track', async (_, { page, origin }) => {
  const ready = Promise.withResolvers();
  page.on('websocket', socket => {
    if (new URL(socket.url()).searchParams.get('role') !== 'pet') return;
    socket.on('framereceived', ({ payload }) => {
      if (JSON.parse(payload).type === 'studio:connection') ready.resolve();
    });
  });
  await page.goto(origin + '/?mode=pet&character=langcore');
  await ready.promise;
  const session = await page.evaluateHandle(async () => {
    const { PetBridgeSocket } = await import('/src/bridge/petBridgeClient.ts');
    const connected = Promise.withResolvers();
    const errors = [];
    const studio = new PetBridgeSocket('studio', message => {
      if (message.type === 'pet:telemetry' && message.telemetry.error) errors.push(message.telemetry.error);
    }, online => { if (online) connected.resolve(); });
    await connected.promise;
    // Use browser-owned audio tracks without physical devices or recording permission.
    const ctx = new AudioContext({ sinkId: { type: 'none' } });
    const tracks = [];
    const capture = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async () => {
      const { stream } = ctx.createMediaStreamDestination();
      tracks.push(stream.getAudioTracks()[0]);
      return stream;
    };
    return {
      tracks, errors,
      command: action => studio.send({ type: 'tracking:command', action }),
      close() {
        navigator.mediaDevices.getUserMedia = capture;
        studio.dispose();
        return ctx.close();
      },
    };
  });
  const start = async count => {
    await session.evaluate(s => s.command('start-audio'));
    await page.waitForFunction(([s, n]) => s.tracks.length === n && s.tracks[n - 1].readyState === 'live', [session, count]);
  };
  try {
    await start(1);
    await session.evaluate(s => s.tracks[0].dispatchEvent(new Event('ended')));
    await page.waitForFunction(s => s.errors.length && s.tracks[0].readyState === 'ended', session);
    const error = await session.evaluate(s => s.errors[0]);
    assert.match(error, /microphone/i);
    await page.getByText(error, { exact: true }).waitFor();

    await start(2);
    await session.evaluate(s => s.command('stop-audio'));
    await page.waitForFunction(s => s.tracks[1].readyState === 'ended', session);
    await start(3);
    assert.equal(await session.evaluate(s => {
      s.tracks[1].dispatchEvent(new Event('ended'));
      return s.tracks[2].readyState;
    }), 'live');
    await session.evaluate(s => s.command('stop-audio'));
    await page.waitForFunction(s => s.tracks[2].readyState === 'ended', session);
    assert.deepEqual(await session.evaluate(s => s.errors), [error]);
  } finally {
    await session.evaluate(s => s.close());
  }
});
