import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { on, once } from 'node:events';
import { WebSocket } from 'ws';
import { createBridgeController } from '../../scripts/vtsIphoneBridgePlugin.mjs';
import { browserTest } from '../helpers/browser.mjs';

browserTest('the camera stream follows a lazy video across documents and releases its track', async (_t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { canvasCamera } = await import('/tests/helpers/offlineMedia.mjs');
    const { inspectForegroundWebcamState, resolveWebcamVideoTarget } = await import('/src/hooks/webcamRecovery.ts');
    const camera = canvasCamera();
    const { stream, tracker } = camera;
    const [track] = stream.getVideoTracks();
    const makeVideo = (doc) => {
      const video = doc.createElement('video');
      video.muted = true;
      doc.body.append(video);
      return video;
    };
    const mainVideo = makeVideo(document);
    const portal = document.createElement('iframe');
    document.body.append(portal);
    const attach = async (miniStageOpen, pipVideo) => {
      const video = resolveWebcamVideoTarget({ miniStageOpen, pipVideo, mainVideo });
      await tracker.attachVideo(video);
      return video.srcObject === stream && !video.paused;
    };
    try {
      const started = await attach(false, null);
      const waiting = await attach(true, null);
      const first = makeVideo(portal.contentDocument);
      const opened = await attach(true, first) && mainVideo.srcObject === null;
      first.pause();
      const foreground = inspectForegroundWebcamState({ running: true, starting: false, hidden: false, video: first });
      document.dispatchEvent(new Event('visibilitychange'));
      const staleIgnored = first.paused;
      first.ownerDocument.dispatchEvent(new Event('visibilitychange'));
      const resumed = !first.paused;
      const closed = await attach(false, first) && first.srcObject === null;
      const second = makeVideo(portal.contentDocument);
      const reopened = await attach(true, second) && mainVideo.srcObject === null;
      // A canvas track may decline the requested mode. Record the constraints delivered to the
      // browser, forwarding the actual call and result unchanged.
      const requested = [];
      const apply = track.applyConstraints.bind(track);
      track.applyConstraints = constraints => {
        requested.push(constraints.frameRate.ideal);
        return apply(constraints);
      };
      for (const cap of [30, 60, 30, 0]) {
        await tracker.setCaptureFpsLimit(cap);
      }
      tracker.stop();
      return { started, waiting, opened, foreground, staleIgnored, resumed, closed, reopened, requested,
        detached: second.srcObject === null, track: track.readyState };
    } finally {
      camera.dispose();
    }
  });
  assert.deepEqual(result, {
    started: true, waiting: true, opened: true, foreground: 'resume-video', staleIgnored: true, resumed: true,
    closed: true, reopened: true, requested: [30, 60, 30, 60], detached: true, track: 'ended',
  });
});

browserTest('changing microphone releases the old audio stream and requests the current selection', async (_t, { page, origin }) => {
  await page.goto(origin + '/__blank');
  const result = await page.evaluate(async () => {
    const { AudioLipSyncAnalyzer } = await import('/tests/helpers/offlineMedia.mjs');
    const { requestMic } = await import('/src/engine/micDevice.ts');
    const source = new AudioContext({ sinkId: { type: 'none' } });
    const requests = [];
    const tracks = [];
    let selection = '';
    const analyzer = new AudioLipSyncAnalyzer({
      getUserMedia: constraints => requestMic(async (request, id) => {
        requests.push({ request, id });
        const stream = source.createMediaStreamDestination().stream;
        tracks.push(stream.getAudioTracks()[0]);
        return stream;
      }, constraints, selection),
    });
    try {
      await analyzer.start();
      selection = 'usb';
      await analyzer.start();
      const during = tracks.map(t => t.readyState);
      analyzer.stop();
      return { requests, during, stopped: tracks.map(t => t.readyState) };
    } finally {
      analyzer.stop();
      await source.close();
    }
  });
  assert.deepEqual(result, {
    requests: [
      { request: { audio: true, video: false }, id: '' },
      { request: { audio: { deviceId: { exact: 'usb' } }, video: false }, id: 'usb' },
    ],
    during: ['ended', 'live'],
    stopped: ['ended', 'ended'],
  });
});

// Hold the browser's real permission result until the user has cancelled the request.
async function holdCaptureResult(page) {
  const resume = await page.evaluateHandle(() => {
    const media = navigator.mediaDevices;
    const request = media.getUserMedia;
    const gate = Promise.withResolvers();
    media.getUserMedia = constraints => {
      media.getUserMedia = request;
      return media.getUserMedia(constraints).finally(() => gate.promise);
    };
    return gate.resolve;
  });
  return () => resume.evaluate(release => release());
}

browserTest('Studio remembers camera preferences and preserves the current mode on cancellation and denial', async (_t, { page, origin }) => {
  await page.goto(origin + '/?character=langcore');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const cap = page.locator('[data-webcam-fps-cap]').getByRole('button', { name: '30 FPS' });
  const camera = page.locator('[data-camera-panel]');
  const privacy = button('Privacy');
  await cap.click();
  await button('Mirror').click();
  await privacy.click();
  await button('Turn Off').click();
  assert.equal(await privacy.getAttribute('aria-pressed'), 'false');
  await page.reload();
  assert.equal(await cap.getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Mirror').getAttribute('aria-pressed'), 'false');
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');

  const release = await holdCaptureResult(page);
  await button('Manual').click();
  await privacy.click();
  await button('Turn Off').click();
  await camera.click();
  await button('Cancel camera start').click();
  await release();
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Manual').getAttribute('aria-pressed'), 'true');

  await button('Demo').click();
  await privacy.click();
  await button('Turn Off').click();
  await button('Track').click();
  await page.getByRole('alert').filter({ hasText: /camera/i }).first().waitFor();
  assert.equal(await button('Demo').getAttribute('aria-pressed'), 'true');
  assert.equal(await privacy.getAttribute('aria-pressed'), 'true');
  assert.equal(await camera.getAttribute('aria-busy'), 'false');
  assert.equal(await camera.textContent(), 'Start Tracking');
  await button('Audio').click();
  await page.getByRole('status').filter({ hasText: /microphone/i }).first().waitFor();
  assert.equal(await button('Audio').getAttribute('aria-pressed'), 'false');
  assert.equal(await button('Audio').getAttribute('aria-busy'), 'false');
});

browserTest('Mini Stage can cancel a camera request before the permission result arrives', async (t, { page, context, origin }) => {
  await page.route('**/api/pet/status', route => route.abort());
  await page.goto(origin + '/?mode=manual');
  if (!await page.evaluate(() => typeof window.documentPictureInPicture?.requestWindow === 'function')) {
    return t.skip('Document Picture-in-Picture is unavailable in this browser');
  }
  const opened = context.waitForEvent('page', { timeout: 15_000 });
  await page.getByRole('button', { name: /Pop out an always-on-top Mini Stage/ }).click();
  const pip = await opened;
  pip.setDefaultTimeout(15_000);
  const start = pip.getByRole('button', { name: 'Start Tracking', exact: true });
  const release = await holdCaptureResult(page);
  await start.click();
  await page.getByRole('button', { name: 'Cancel camera start' }).waitFor();
  await pip.getByRole('button', { name: 'Cancel camera start' }).press('Enter');
  await start.waitFor();
  await release();
  await page.getByRole('button', { name: 'Start Tracking', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Manual', exact: true }).getAttribute('aria-pressed'), 'true');
}, { nativePopups: true });

browserTest('Pet reports a failed camera handoff, returns to Follow and keeps independent modes', async (t, { page, origin }) => {
  const studio = new WebSocket(origin.replace('http:', 'ws:') + '/pet-ws?role=studio', { origin });
  t.after(() => studio.terminate());
  await once(studio, 'open');
  const updates = on(studio, 'message', { signal: t.signal });
  t.after(() => updates.return());

  async function handoff(trackingMode, webcamEnabled) {
    studio.send(JSON.stringify({
      type: 'state:sync',
      state: {
        characterId: 'langcore', activeExpressionId: 'default', partStates: {}, locale: 'en',
        trackingMode, webcamEnabled, audioLipSyncEnabled: !webcamEnabled,
      },
    }));
    for (;;) {
      const { value: [data] } = await updates.next();
      const msg = JSON.parse(data);
      if (msg.type === 'pet:telemetry' && msg.telemetry.error) return msg;
    }
  }

  // The bridge retains the initial handoff while the Pet page starts.
  const first = handoff('webcam', true);
  await page.goto(origin + '/?mode=pet&character=langcore');
  const failed = await first;
  assert.equal(failed.cameraEnded, true);
  assert.equal(failed.telemetry.active, false);
  assert.equal(failed.telemetry.faceDetected, false);
  await page.getByText('cursor', { exact: true }).waitFor({ state: 'attached' });

  const audio = await handoff('demo', false);
  assert.ok(!audio.cameraEnded);
  await page.getByText('demo', { exact: true }).waitFor({ state: 'attached' });

  const retry = await handoff('manual', true);
  assert.equal(retry.cameraEnded, true);
  assert.equal(retry.telemetry.active, false);
  await page.getByText('manual', { exact: true }).waitFor({ state: 'attached' });
});

function iphoneTest(name, run) {
  let bridge;
  browserTest(name, async (t, { origin, page }) => {
    const { hostname, port } = new URL(origin);
    const loopback = Promise.withResolvers();
    bridge = createBridgeController({
      createSocket(type) {
        const socket = createSocket(type);
        const bind = socket.bind.bind(socket);
        // Keep both ends of the real UDP request on the isolated browser server's loopback address.
        socket.bind = (_port, _host, ready) => bind(Number(port), hostname, ready);
        socket.once('message', loopback.resolve);
        return socket;
      },
    });
    t.after(() => bridge.close());
    await page.goto(origin + '/?source=iphone&mode=manual');
    const button = name => page.getByRole('button', { name, exact: true });
    await page.getByPlaceholder('e.g. 192.168.1.105').fill(hostname);
    await page.getByLabel('iPhone UDP Port').fill(port);
    await run({ page, bridge, button, hostname, port, loopback });
  }, { middleware: (...args) => bridge.middleware(...args) });
}

iphoneTest('a delayed iPhone connection cannot reclaim the selected webcam', async ({ page, bridge, button, hostname, port, loopback }) => {
  async function delayReply(action, button) {
    const held = Promise.withResolvers();
    const url = '**/api/iphone/' + action;
    await page.route(url, route => held.resolve(route), { times: 1 });
    await button.click();
    const request = await held.promise;
    if (action === 'connect') {
      assert.deepEqual(request.request().postDataJSON(), { ip: hostname, port: Number(port) });
    }
    const response = await request.fetch();
    assert.equal((await response.json()).status.connected, action === 'connect');
    return async () => {
      const received = page.waitForResponse(url);
      await request.fulfill({ response });
      await (await received).finished();
      await page.getByRole('button', { name: 'Mirror', exact: true }).click();
    };
  }
  const finishConnect = await delayReply('connect', button('Connect iPhone'));
  await button('Webcam').click();
  const camera = page.locator('[data-camera-panel]');
  await camera.waitFor();
  assert.equal(JSON.parse(await loopback.promise).messageType, 'iOSTrackingDataRequest');
  assert.equal(bridge.getStatus().receiving, false, 'a looped-back request is not a tracking frame');
  await finishConnect();
  const webcamSelected = await camera.isVisible();
  await button('iPhone VTS').click();
  const finishDisconnect = await delayReply('disconnect', button('Waiting for iPhone (Stop)'));
  await button('Webcam').click();
  await camera.click();
  const error = page.getByRole('alert').filter({ hasText: /camera/i }).first();
  await error.waitFor();
  await finishDisconnect();
  const webcamErrorVisible = await error.isVisible();
  assert.deepEqual({ webcamSelected, webcamErrorVisible }, { webcamSelected: true, webcamErrorVisible: true });
  await button('iPhone VTS').click();
  await button('Connect iPhone').click();
  await page.getByRole('status').filter({ hasText: /Requested iPhone/ }).first().waitFor();
  await button('Waiting for iPhone (Stop)').click();
  await button('Connect iPhone').waitFor();
  assert.equal(bridge.getStatus().connected, false);
});

iphoneTest('a failed iPhone stop tells the user to retry and confirmed stops release only Track mode', async ({ page, bridge, button }) => {
  const connect = button('Connect iPhone');
  const stop = button('Waiting for iPhone (Stop)');
  const selectedMode = () => page.getByRole('navigation', { name: 'Tracking mode' })
    .locator('button[aria-pressed="true"]').getAttribute('aria-label');
  await connect.click();
  await stop.waitFor();
  assert.equal(await selectedMode(), 'Track');
  await page.route('**/api/iphone/disconnect', route => route.abort('connectionfailed'), { times: 1 });
  await stop.press('Enter');
  const notice = page.getByRole('status').filter({ hasText: /disconnect/i }).first();
  await notice.waitFor();
  assert.equal(bridge.getStatus().connected, true);
  assert.match(await notice.textContent(), /try again/i);
  assert.ok(await stop.isEnabled());
  await stop.click();
  await connect.waitFor();
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(await selectedMode(), 'Follow');
  await connect.click();
  await stop.waitFor();
  await button('Demo').click();
  await stop.click();
  await connect.waitFor();
  assert.equal(bridge.getStatus().connected, false);
  assert.equal(await selectedMode(), 'Demo');
});

iphoneTest('selecting an idle webcam leaves iPhone tracking and keeps camera errors on the webcam tab', async ({ page, button }) => {
  await button('Connect iPhone').click();
  await button('Waiting for iPhone (Stop)').waitFor();
  await button('Webcam').click();
  const follow = page.getByRole('navigation', { name: 'Tracking mode' }).getByRole('button', { name: 'Follow', exact: true });
  assert.equal(await follow.getAttribute('aria-pressed'), 'true');
  await page.locator('[data-camera-panel]').click();
  const error = page.getByRole('alert').filter({ hasText: /camera/i }).first();
  await error.waitFor();
  await button('iPhone VTS').click();
  await button('Waiting for iPhone (Stop)').waitFor();
  assert.equal(await error.isVisible(), false);
});

iphoneTest('a second Studio can stop the shared iPhone without receiving its hotkeys on Webcam', async ({ page, bridge, button, hostname, port }) => {
  await button('Connect iPhone').click();
  await button('Waiting for iPhone (Stop)').waitFor();
  const peer = await page.context().newPage();
  peer.setDefaultTimeout(15_000);
  await peer.goto(page.url());
  await peer.getByRole('button', { name: 'Waiting for iPhone (Stop)' }).waitFor();
  await peer.getByRole('button', { name: 'Webcam', exact: true }).click();
  await button('Privacy').click();
  await button('Turn Off').click();
  assert.equal(await button('Privacy').getAttribute('aria-pressed'), 'false');

  const phone = createSocket('udp4');
  let frames;
  try {
    phone.bind(0, hostname);
    await once(phone, 'listening');
    // Only the first frame carries the hotkey. Keep the stream live until the other tab stops it.
    phone.send(JSON.stringify({ FaceFound: true, Hotkey: 2 }), Number(port), hostname);
    const frame = JSON.stringify({ FaceFound: true });
    frames = setInterval(() => phone.send(frame, Number(port), hostname), 1000 / 30);
    await page.locator('[data-expr-id="happy"][aria-pressed="true"]').waitFor();
    await page.getByRole('button', { name: /^Disconnect/ }).waitFor();
    await peer.getByRole('button', { name: 'iPhone VTS', exact: true }).click();
    await peer.getByRole('button', { name: /^Disconnect/ }).click();
    await button('Connect iPhone').waitFor();
    assert.equal(bridge.getStatus().connected, false);
  } finally {
    clearInterval(frames);
    phone.close();
  }
  assert.deepEqual({
    peerExpression: await peer.locator('[data-expr-id][aria-pressed="true"]').getAttribute('data-expr-id'),
    follow: await button('Follow').getAttribute('aria-pressed'),
    privacy: await button('Privacy').getAttribute('aria-pressed'),
  }, { peerExpression: 'default', follow: 'true', privacy: 'true' });
});
