import test from 'node:test';
import assert from 'node:assert/strict';

test('holo card parameter clamps, view vector, and backside visibility obey holo-card contract', async () => {
  const {
    clampHoloDepth,
    computeHoloViewVector,
    isHoloCardFrontVisible,
    snapCardFlipBase,
  } = await import('../src/engine/holoCardMath.ts');

  assert.equal(clampHoloDepth(-10), -3);
  assert.equal(clampHoloDepth(10), 3);
  assert.equal(clampHoloDepth(1.25), 1.25);
  assert.equal(clampHoloDepth(Number.NaN), 0);

  const view = computeHoloViewVector(30, -30);
  assert.ok(Math.abs(view.viewX - -0.325) < 1e-6);
  assert.ok(Math.abs(view.viewY - 0.325) < 1e-6);

  // Front visible around 0 deg and 360 deg; back isolated around 180 deg
  assert.equal(isHoloCardFrontVisible(0, 0), true);
  assert.equal(isHoloCardFrontVisible(20, 40), true);
  assert.equal(isHoloCardFrontVisible(0, 90), false);
  assert.equal(isHoloCardFrontVisible(180, 180), true);
  assert.equal(isHoloCardFrontVisible(0, 180), false);
  assert.equal(isHoloCardFrontVisible(10, 195), false);
  assert.equal(isHoloCardFrontVisible(0, 360), true);

  assert.equal(snapCardFlipBase(40), 0);
  assert.equal(snapCardFlipBase(130), 180);
  assert.equal(snapCardFlipBase(-120), -180);
  assert.equal(snapCardFlipBase(350), 360);
});

test('computeArtAspectScale preserves exact character proportions across desktop, mobile, and 5:7 sources', async () => {
  const { computeArtAspectScale } = await import('../src/engine/holoCardMath.ts');

  // Wide desktop canvas (1440x900) mapped onto 5:7 portrait card (aspect 1.4) -> crops X only
  const desktop = computeArtAspectScale(1440, 900, 1.4);
  assert.equal(desktop.scaleY, 1);
  assert.ok(Math.abs(desktop.scaleX - (900 / 1440) / 1.4) < 1e-6);

  // Tall mobile canvas (390x844) mapped onto 5:7 portrait card -> crops Y only
  const mobile = computeArtAspectScale(390, 844, 1.4);
  assert.equal(mobile.scaleX, 1);
  assert.ok(Math.abs(mobile.scaleY - 1.4 / (844 / 390)) < 1e-6);

  // Matching 5:7 imported image -> exact 1:1 UV
  const exact = computeArtAspectScale(1000, 1400, 1.4);
  assert.deepEqual(exact, { scaleX: 1, scaleY: 1 });
});

test('computeCardTiltFromTracking and stepCardOrientation couple cleanly to gyro, webcam, demo, and cursor', async () => {
  const { computeCardTiltFromTracking, stepCardOrientation } = await import(
    '../src/engine/holoCardMath.ts'
  );

  const gyroTilt = computeCardTiltFromTracking({
    mode: 'gyro',
    timeSec: 0,
    pointerNormX: 0,
    pointerNormY: 0,
    headYawDeg: 20,
    headPitchDeg: -12,
  });
  assert.ok(gyroTilt.tiltY > 15 && gyroTilt.tiltY <= 34);
  assert.ok(gyroTilt.tiltX > 10 && gyroTilt.tiltX <= 30);

  const demo0 = computeCardTiltFromTracking({
    mode: 'demo',
    timeSec: 0,
    pointerNormX: 0,
    pointerNormY: 0,
    headYawDeg: 0,
    headPitchDeg: 0,
  });
  assert.ok(Math.abs(demo0.tiltY - 30) < 1e-6);

  const tracking = { timeSec: 0, pointerNormX: -1, pointerNormY: 1, headYawDeg: 15, headPitchDeg: -10 };
  const head = computeCardTiltFromTracking({ ...tracking, mode: 'webcam' });
  const pointer = computeCardTiltFromTracking({ ...tracking, mode: 'cursor' });
  assert.ok(head.tiltX < 0 && head.tiltY > 0);
  assert.ok(pointer.tiltX > 0 && pointer.tiltY < 0);

  let pose = { x: 0, y: 0, tx: 12, ty: 180, base: 180 };
  for (let i = 0; i < 40; i++) {
    pose = stepCardOrientation(pose, 0.03);
  }
  assert.ok(Math.abs(pose.x - 12) < 0.1);
  assert.ok(Math.abs(pose.y - 180) < 0.2);
});

test('classifyImportedCardFiles detects holo-card packs, banana3-25d-parallax folders, and single backgrounds', async () => {
  const { classifyImportedCardFiles } = await import('../src/engine/holoCardMath.ts');

  const holo = classifyImportedCardFiles([
    'my-card/manifest.json',
    'my-card/character.png',
    'my-card/background.png',
    'my-card/ui.png',
    'my-card/structure.png',
    'my-card/back.png',
  ]);
  assert.equal(holo.kind, 'holo-pack');
  assert.equal(holo.character, 'my-card/character.png');
  assert.equal(holo.background, 'my-card/background.png');
  assert.equal(holo.ui, 'my-card/ui.png');
  assert.equal(holo.structure, 'my-card/structure.png');
  assert.equal(holo.back, 'my-card/back.png');

  const parallax = classifyImportedCardFiles([
    '20261211_110000/original_raw.jpg',
    '20261211_110000/original_clean.png',
    '20261211_110000/qa/qa_layers_composite.png',
    '20261211_110000/scene_config.json',
    '20261211_110000/layers/L3.png',
    '20261211_110000/layers/L1.png',
    '20261211_110000/layers/L2.png',
  ]);
  assert.equal(parallax.kind, 'parallax-layers');
  assert.equal(parallax.sceneConfig, '20261211_110000/scene_config.json');
  assert.deepEqual(parallax.parallaxLayers, [
    '20261211_110000/layers/L1.png',
    '20261211_110000/layers/L2.png',
    '20261211_110000/layers/L3.png',
  ]);

  const single = classifyImportedCardFiles(['wallpaper.png']);
  assert.equal(single.kind, 'single-background');
  assert.equal(single.background, 'wallpaper.png');
});

test('3D volumetric slab layout, parallax Z planes, and dynamic wall lighting satisfy physical invariants', async () => {
  const {
    clampHoloThickness,
    computeVolumetricSlabLayout,
    computeParallaxLayerZOffsets,
    computeSlabFaceLighting,
  } = await import('../src/engine/holoCardMath.ts');

  assert.equal(clampHoloThickness(-5), 0);
  assert.equal(clampHoloThickness(99), 48);
  assert.equal(clampHoloThickness(Number.NaN), 28);

  // Zero thickness degrades cleanly to flat card
  const flat = computeVolumetricSlabLayout({ thicknessMm: 0, depth: 1.5, cardWidthPx: 340 });
  assert.equal(flat.volumetric, false);
  assert.equal(flat.slabPx, 0);
  assert.equal(flat.extrusionStrength, 0);

  // Volumetric recessed depth places character physically between recessed backdrop and front crystal glass
  const recessed = computeVolumetricSlabLayout({ thicknessMm: 28, depth: -2.0, cardWidthPx: 340 });
  assert.equal(recessed.volumetric, true);
  assert.ok(recessed.slabPx > 25);
  assert.ok(recessed.backPlateZ < recessed.backdropZ);
  assert.ok(recessed.backdropZ < recessed.characterZ);
  assert.ok(recessed.characterZ < recessed.frontGlassZ);
  assert.ok(recessed.extrusionStrength > 0.5);

  // Positive pop-out depth floats character physically in front of the front glass plane, with plaque ahead
  const popOut = computeVolumetricSlabLayout({ thicknessMm: 32, depth: 2.2, cardWidthPx: 340 });
  assert.ok(popOut.characterZ > popOut.frontGlassZ);
  assert.ok(popOut.plaqueZ > popOut.characterZ);

  // Multi-layer banana3-25d-parallax Z slices are strictly ascending inside the shadowbox chamber
  const zs = computeParallaxLayerZOffsets(4, recessed.halfSlabPx);
  assert.equal(zs.length, 4);
  for (let i = 1; i < zs.length; i++) {
    assert.ok(zs[i] > zs[i - 1], 'parallax layers must advance strictly forward along Z');
  }
  assert.ok(zs[0] >= -recessed.halfSlabPx);
  assert.ok(zs[zs.length - 1] < recessed.halfSlabPx);

  // Lighting responds monotonically to card rotation
  const tiltedLeft = computeSlabFaceLighting(-8, -32, 30);
  const tiltedRight = computeSlabFaceLighting(-8, 32, 30);
  assert.ok(tiltedLeft.rightLight > tiltedRight.rightLight);
  assert.ok(tiltedRight.leftLight > tiltedLeft.leftLight);
  assert.ok(tiltedLeft.glassSheenPct < tiltedRight.glassSheenPct);
  assert.ok(tiltedLeft.shadowOffsetX > tiltedRight.shadowOffsetX);
});

test('computeSubjectAutoFitRect frames any Live2D silhouette isotropically without cropping hands or ears', async () => {
  const { computeSubjectAutoFitRect } = await import('../src/engine/holoCardMath.ts');

  // 1) Knee-up portrait touching bottom of 1440x900 canvas -> grounded near bottom with 6% side/top margin
  const kneeUp = computeSubjectAutoFitRect(
    { minX: 460, minY: 70, maxX: 980, maxY: 899, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  const bottomGap = rect => 1400 - rect.dy - rect.dh;
  assert.ok(bottomGap(kneeUp) > 0 && bottomGap(kneeUp) < kneeUp.dy);
  assert.ok(kneeUp.dx >= 59 && kneeUp.dx + kneeUp.dw <= 941);
  assert.ok(kneeUp.dy >= 83 && kneeUp.dy + kneeUp.dh <= 1366);
  // Strict isotropic scaling (no horizontal/vertical distortion)
  assert.ok(Math.abs(kneeUp.dw / kneeUp.sw - kneeUp.dh / kneeUp.sh) < 1e-6);

  // 2) Full-body floating chibi well above bottom edge -> vertically centered inside the card/brick
  const chibi = computeSubjectAutoFitRect(
    { minX: 500, minY: 200, maxX: 900, maxY: 620, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  assert.ok(Math.abs((chibi.dy + chibi.dh / 2) - 700) < 2);
  assert.ok(Math.abs(chibi.dw / chibi.sw - chibi.dh / chibi.sh) < 1e-6);

  // 3) Wide-winged character -> constrained cleanly by horizontal padding without chopping wings
  const winged = computeSubjectAutoFitRect(
    { minX: 100, minY: 200, maxX: 1300, maxY: 700, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  assert.ok(winged.dx >= 59 && winged.dx + winged.dw <= 941);
  assert.ok(Math.abs(winged.dw / winged.sw - winged.dh / winged.sh) < 1e-6);
  assert.ok(Math.abs(winged.dy - bottomGap(winged)) < 1);

  // The same wide silhouette touching the source's bottom must sit on the portrait baseline.
  const grounded = computeSubjectAutoFitRect(
    { minX: 100, minY: 399, maxX: 1300, maxY: 899, srcW: 1440, srcH: 900 },
    1000,
    1400
  );
  assert.equal(grounded.dw, winged.dw);
  assert.equal(grounded.dh, winged.dh);
  assert.ok(Math.abs(bottomGap(grounded) - bottomGap(kneeUp)) < 1);
});

test('the CLI embeds a centered, proportionally fitted PNG and leaves a paired pack intact', async t => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { PNG } = await import('pngjs');
  const { runBuildHoloCardCli } = await import('../scripts/build-holo-card.mjs');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'holo-cli-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const png = new PNG({ width: 120, height: 120 });
  for (let y = 20; y < 100; y++) {
    for (let x = 40; x < 90; x++) png.data.set([95, 211, 243, 255], (y * png.width + x) * 4);
  }
  const source = PNG.sync.write(png);
  const character = path.join(dir, 'character.png');
  await fs.writeFile(character, source);
  const build = async (...args) => {
    const out = path.join(await fs.mkdtemp(path.join(dir, 'out-')), 'offline.html');
    await runBuildHoloCardCli([...args, '--out', out]);
    const html = await fs.readFile(out, 'utf8');
    return Array.from(html.matchAll(/data:image\/png;base64,([a-z0-9+/=]+)/gi), m => Buffer.from(m[1], 'base64'));
  };

  const [fitted] = await build('--character', character);
  const { width, height, data } = PNG.sync.read(fitted);
  assert.equal(height / width, 1.4);
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[(y * width + x) * 4 + 3]) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  assert.ok(left > 0 && top > 0 && right < width - 1 && bottom < height - 1);
  assert.ok(Math.abs(left + right - width) <= 2 && Math.abs(top + bottom - height) <= 2);
  assert.ok(Math.abs((right - left) / (bottom - top) - 50 / 80) < 0.01);
  const center = (height / 2 * width + width / 2) * 4;
  assert.deepEqual([...data.subarray(center, center + 4)], [95, 211, 243, 255]);

  const originals = [source];
  for (const name of ['background.png', 'ui.png', 'structure.png', 'back.png']) {
    png.data.fill(originals.length * 45);
    const bytes = PNG.sync.write(png);
    await fs.writeFile(path.join(dir, name), bytes);
    originals.push(bytes);
  }
  const packed = await build('--pack', dir);
  assert.equal(packed.length, originals.length);
  for (const bytes of originals) assert.ok(packed.some(part => part.equals(bytes)));
  assert.deepEqual(await build('--character', character, '--no-autofit'), [source]);
  // pnpm can forward an explicit separator. Only the leading one is valid.
  assert.deepEqual(await build('--', '--character', character, '--no-autofit'), [source]);
  await assert.rejects(build('--', '--unknown'), /Unknown option: --unknown/);
  await assert.rejects(build('--character', character, '--'), /Unknown option: --/);
});

test('standalone cards escape metadata, preserve the selected language and have no external dependencies', async () => {
  const { buildStandaloneHoloCardHtml } = await import('../src/engine/holoCardExport.ts');
  const payload = {
    locale: 'zh-TW', name: '角色</script><b>標題 & "SSR"</b>', aspect: 1.4, depth: 0,
    contourGlow: 0.4, foilPower: 1, characterDataUrl: 'data:image/png;base64,AAAA',
  };
  const html = buildStandaloneHoloCardHtml(payload);
  assert.match(html, /<html lang="zh-TW">/);
  assert.match(html, /角色&lt;\/script&gt;&lt;b&gt;標題 &amp; &quot;SSR&quot;/);
  assert.doesNotMatch(html, /角色<\/script>/);
  assert.doesNotMatch(html, /<(?:script|link)\b[^>]*\b(?:src|href)\s*=/i);
  const escaped = buildStandaloneHoloCardHtml({ ...payload, locale: 'ja" data-extra="value' });
  assert.doesNotMatch(escaped, /lang="ja" data-extra/);
});
