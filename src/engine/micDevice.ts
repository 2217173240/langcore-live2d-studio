export interface MicDevice {
  id: string;
  label: string;
}

/**
 * Selectable microphones. Browsers hide ids and labels until the microphone is allowed, and Chromium
 * adds `default` / `communications` aliases that repeat a real device; both are left out.
 */
export function listMicDevices(
  devices: readonly Pick<MediaDeviceInfo, 'kind' | 'deviceId' | 'label'>[]
): MicDevice[] {
  return devices
    .filter(
      (d) =>
        d.kind === 'audioinput' &&
        d.label !== '' &&
        !['', 'default', 'communications'].includes(d.deviceId)
    )
    .map((d) => ({ id: d.deviceId, label: d.label }));
}

export function isMissingMicError(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('name' in error)) return false;
  return error.name === 'NotFoundError' || (error.name === 'OverconstrainedError' &&
    (!('constraint' in error) || !error.constraint || error.constraint === 'deviceId'));
}

/**
 * Opens the chosen microphone; '' means the system default. The id has to be `exact`: Chrome can open
 * the default microphone for an ideal id. An unplugged choice opens the system default.
 */
export async function requestMic(
  getUserMedia: (constraints: MediaStreamConstraints, selectedId: string) => Promise<MediaStream>,
  constraints: MediaStreamConstraints,
  deviceId: string
): Promise<MediaStream> {
  if (!deviceId) return getUserMedia(constraints, '');
  try {
    return await getUserMedia({ ...constraints, audio: { deviceId: { exact: deviceId } } }, deviceId);
  } catch (err) {
    if (!isMissingMicError(err)) throw err;
    return getUserMedia(constraints, '');
  }
}
