import {
  encodeCast,
  type StageCast,
} from './castCore';

export {
  MAX_GUESTS,
  OFFSET_X_RANGE,
  OFFSET_Y_RANGE,
  SCALE_MAX,
  SCALE_MIN,
  addGuest,
  applyActorView,
  applyLookShift,
  arrangeCast,
  createInitialCastHydrationPlan,
  createSoloCast,
  encodeCast,
  hydratePendingCastStep,
  isEveryoneLinked,
  isRemoteCharacterFromRepo,
  linkAll,
  linkOnly,
  mirrorParams,
  patchActor,
  prunePendingCastRepo,
  recoverIfUnlinked,
  removeGuest,
  removeGuestsByCharacterId,
  removeGuestsFromRepo,
  shouldFlushCastStorageOnAutoLoadComplete,
  type GuestActor,
  type PendingCastHydration,
  type StageCast,
} from './castCore';

// ---------------------------------------------------------------------------
// Persistence: compact `cast=` URL value (share links, OBS browser sources) + localStorage.
// Format: actors joined by ",", fields joined by "~":  <charId|_>~x~y~scale~flags
// "_" is the main character; flags: l = linked, m = mirror, f = front.
// ---------------------------------------------------------------------------

const CAST_STORAGE_KEY = 'live2d-studio-stage-cast';

export function readRawStoredCast(): string | null {
  try {
    return window.localStorage.getItem(CAST_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function storeCast(cast: StageCast): void {
  try {
    if (cast.guests.length === 0) window.localStorage.removeItem(CAST_STORAGE_KEY);
    else window.localStorage.setItem(CAST_STORAGE_KEY, encodeCast(cast));
  } catch {
    // ignore storage errors
  }
}
