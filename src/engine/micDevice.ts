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

/**
 * Opens the chosen microphone; '' means the system default. The id has to be `exact`: Chrome can open
 * the default microphone for an ideal id. An unplugged choice opens the system default.
 */
export async function requestMic(
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>,
  constraints: MediaStreamConstraints,
  deviceId: string
): Promise<MediaStream> {
  if (!deviceId) return getUserMedia(constraints);
  try {
    return await getUserMedia({ ...constraints, audio: { deviceId: { exact: deviceId } } });
  } catch (err) {
    if ((err as Error).name !== 'OverconstrainedError') throw err;
    return getUserMedia(constraints);
  }
}
