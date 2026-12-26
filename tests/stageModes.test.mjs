import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAcceptStageInteractiveCommand,
  canCommitEnterHoloCard,
  canToggleDesktopPet,
  planExternalPetOpened,
  planHoloCardToggle,
  planSarCardTransition,
  resetHoloCardExitSettings,
  resolveMainLoopPolicy,
  resolvePetCloseResult,
  shouldPauseStudioAgentDriver,
} from '../src/stage/stageModes.ts';

test('resetHoloCardExitSettings clears immersive, imported subject, and custom background while preserving other fields', () => {
  const dirty = {
    immersive: true,
    subjectMode: 'imported',
    bgPreset: 'custom',
    displayMode: 'slab',
    foilPower: 0.75,
  };
  assert.deepEqual(resetHoloCardExitSettings(dirty), {
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: 'prism_cosmos',
    displayMode: 'slab',
    foilPower: 0.75,
  });

  const nonCustomBg = {
    immersive: true,
    subjectMode: 'live2d',
    bgPreset: 'sakura_shrine',
  };
  assert.deepEqual(resetHoloCardExitSettings(nonCustomBg), {
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: 'sakura_shrine',
  });

  const alreadyClean = {
    immersive: false,
    subjectMode: 'live2d',
    bgPreset: 'sakura_shrine',
  };
  assert.equal(resetHoloCardExitSettings(alreadyClean), alreadyClean);
});

test('entering Holo Card requests closure of the current Mini Stage or Desktop Pet', () => {
  assert.deepEqual(
    planHoloCardToggle({
      holoCardOpen: true,
      petOpen: false,
      miniStageOpen: false,
    }),
    {
      action: 'exit',
      closeMiniStage: false,
      closePet: false,
      dismissOverlays: false,
    }
  );

  assert.deepEqual(
    planHoloCardToggle({
      holoCardOpen: false,
      petOpen: false,
      miniStageOpen: true,
    }),
    {
      action: 'enter',
      closeMiniStage: true,
      closePet: false,
      dismissOverlays: true,
    }
  );

  assert.deepEqual(
    planHoloCardToggle({
      holoCardOpen: false,
      petOpen: true,
      miniStageOpen: false,
    }),
    {
      action: 'enter',
      closeMiniStage: false,
      closePet: true,
      dismissOverlays: true,
    }
  );
});

test('canCommitEnterHoloCard blocks Holo Card whenever Desktop Pet or Mini Stage is still active', () => {
  assert.equal(canCommitEnterHoloCard({ petOpen: false, miniStageOpen: false }), true);
  assert.equal(canCommitEnterHoloCard({ petOpen: true, miniStageOpen: false }), false);
  assert.equal(canCommitEnterHoloCard({ petOpen: false, miniStageOpen: true }), false);
  assert.equal(canCommitEnterHoloCard({ petOpen: true, miniStageOpen: true }), false);
});

test('planSarCardTransition exits Holo Card and dismisses overlays on open, and closes cleanly on toggle', () => {
  assert.deepEqual(
    planSarCardTransition({ sarCardOpen: false, holoCardOpen: true }, 'toggle'),
    {
      action: 'open',
      exitHoloCard: true,
      dismissOverlays: true,
    }
  );

  assert.deepEqual(
    planSarCardTransition({ sarCardOpen: true, holoCardOpen: false }, 'toggle'),
    {
      action: 'close',
      exitHoloCard: false,
      dismissOverlays: false,
    }
  );

  assert.deepEqual(
    planSarCardTransition({ sarCardOpen: true, holoCardOpen: true }, 'open'),
    {
      action: 'open',
      exitHoloCard: true,
      dismissOverlays: true,
    }
  );
});

test('Desktop Pet needs a launcher to open but only a working bridge to recall', () => {
  const closed = { available: true, open: false };
  assert.equal(canToggleDesktopPet({ ...closed, electronAvailable: false }), false);
  assert.equal(canToggleDesktopPet({ ...closed, electronAvailable: true }), true);
  assert.equal(canToggleDesktopPet(closed), true, 'older bridges omit the launcher capability');
  assert.equal(canToggleDesktopPet({ ...closed, open: true, electronAvailable: false }), true);
  assert.equal(canToggleDesktopPet({ ...closed, available: false }), false);
});

test('planExternalPetOpened exits Holo Card when active, closes Mini Stage, and always dismisses conflicting overlays', () => {
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: true, miniStageOpen: false }), {
    exitHoloCard: true,
    closeMiniStage: false,
    dismissOverlays: true,
  });
  assert.deepEqual(planExternalPetOpened({ holoCardOpen: false, miniStageOpen: true }), {
    exitHoloCard: false,
    closeMiniStage: true,
    dismissOverlays: true,
  });
});

test('resolvePetCloseResult keeps status synchronized even when ok response omits status payload', () => {
  const prev = { open: true, visible: true, characterId: 'langcore' };

  const withClosedStatus = resolvePetCloseResult(
    { ok: true, status: { ...prev, open: false, visible: false } },
    prev
  );
  assert.equal(withClosedStatus.closed, true);
  assert.equal(withClosedStatus.nextStatus?.open, false);

  const withoutStatusPayload = resolvePetCloseResult({ ok: true }, prev);
  assert.equal(withoutStatusPayload.closed, true);
  assert.deepEqual(withoutStatusPayload.nextStatus, {
    open: false,
    visible: false,
    characterId: 'langcore',
  });

  const stillOpen = resolvePetCloseResult({ ok: true, status: { ...prev, open: true } }, prev);
  assert.equal(stillOpen.closed, false);
  assert.equal(stillOpen.nextStatus?.open, true);

  const failed = resolvePetCloseResult({ ok: false }, prev);
  assert.equal(failed.closed, false);
  assert.equal(failed.nextStatus, null);

  // If WebSocket already delivered open: false while the HTTP close request failed, treat Pet as closed
  const closedViaWsBeforeHttpFailure = resolvePetCloseResult(
    { ok: false },
    { ...prev, open: false, visible: false }
  );
  assert.equal(closedViaWsBeforeHttpFailure.closed, true);
  assert.equal(closedViaWsBeforeHttpFailure.nextStatus, null);
});

test('Studio steps only its visible outputs and keeps Agent playback aligned with the active stage', () => {
  const studio = {
    isObsMode: false, sarCardOpen: false, petOpen: false, miniStageOpen: false, obsMirrorStreaming: false,
    isBackgroundTick: false, documentHidden: false,
  };
  const scenarios = [
    ['ordinary Studio', {}, ['main', 'ui']],
    ['floating stage', { miniStageOpen: true }, ['mini', 'ui']],
    ['SAR alone', { sarCardOpen: true }, ['skip', 'paused']],
    ['SAR and floating stage', { sarCardOpen: true, miniStageOpen: true }, ['mini']],
    ['SAR serving OBS', { sarCardOpen: true, obsMirrorStreaming: true }, []],
    ['desktop pet', { petOpen: true }, ['ui', 'paused']],
    ['desktop pet with SAR', { petOpen: true, sarCardOpen: true }, ['skip', 'paused']],
    ['background OBS heartbeat', { obsMirrorStreaming: true, isBackgroundTick: true, documentHidden: true }, []],
  ];
  for (const [name, patch, effects] of scenarios) {
    const snapshot = { ...studio, ...patch };
    assert.deepEqual(resolveMainLoopPolicy(snapshot), {
      skipFrame: effects.includes('skip'),
      renderMainStage: effects.includes('main'),
      renderMiniStage: effects.includes('mini'),
      syncUiState: effects.includes('ui'),
    }, name);
    assert.equal(shouldPauseStudioAgentDriver(snapshot), effects.includes('paused'), name);
  }
});

test('an OBS browser source keeps drawing without Studio UI synchronization or modal suppression', () => {
  for (const sarCardOpen of [true, false]) {
    assert.deepEqual(resolveMainLoopPolicy({
      isObsMode: true, sarCardOpen, petOpen: false, miniStageOpen: false,
      obsMirrorStreaming: false, isBackgroundTick: false, documentHidden: false,
    }), {
      skipFrame: false, renderMainStage: true, renderMiniStage: false, syncUiState: false,
    });
  }
});

test('interactive commands are restricted to the ordinary Studio stage', () => {
  const studio = { isObsMode: false, holoCardOpen: false, sarCardOpen: false, petOpen: false };
  assert.equal(canAcceptStageInteractiveCommand(studio), true);
  for (const mode of ['isObsMode', 'holoCardOpen', 'sarCardOpen', 'petOpen']) {
    assert.equal(canAcceptStageInteractiveCommand({ ...studio, [mode]: true }), false, mode);
  }
});

test('resolveMainLoopPolicy stops drawing the Studio stage only while an OBS source is receiving frames', () => {
  const base = {
    isObsMode: false,
    sarCardOpen: false,
    petOpen: false,
    miniStageOpen: false,
    obsMirrorStreaming: true,
    isBackgroundTick: false,
    documentHidden: false,
    pauseMainRender: true,
  };
  // Paused with a live OBS source: keep stepping and syncing the panel, draw nothing.
  assert.deepEqual(resolveMainLoopPolicy(base), {
    skipFrame: false,
    renderMainStage: false,
    renderMiniStage: false,
    syncUiState: true,
  });
  // No OBS source (never connected, or it dropped): Studio draws again on its own.
  assert.equal(resolveMainLoopPolicy({ ...base, obsMirrorStreaming: false }).renderMainStage, true);
  // Mini Stage keeps its own renderer.
  assert.deepEqual(resolveMainLoopPolicy({ ...base, miniStageOpen: true }), {
    skipFrame: false,
    renderMainStage: false,
    renderMiniStage: true,
    syncUiState: true,
  });
  // The OBS page itself always draws, and the switch is off by default.
  assert.equal(resolveMainLoopPolicy({ ...base, isObsMode: true }).renderMainStage, true);
  assert.equal(resolveMainLoopPolicy({ ...base, pauseMainRender: undefined }).renderMainStage, true);
});
