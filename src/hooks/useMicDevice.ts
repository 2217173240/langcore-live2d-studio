import { useCallback, useEffect, useRef, useState } from 'react';
import { listMicDevices, type MicDevice } from '../engine/micDevice';

const MIC_DEVICE_STORAGE_KEY = 'live2d-studio-mic-device';

/** Remembers the chosen microphone and keeps the device list current while devices come and go. */
export function useMicDevice(micActive: boolean) {
  const [micDevices, setMicDevices] = useState<MicDevice[]>([]);
  const [micDeviceId, setMicDeviceId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(MIC_DEVICE_STORAGE_KEY) ?? '';
    } catch {
      // ignore storage errors
      return '';
    }
  });
  const micDeviceIdRef = useRef(micDeviceId);

  // Labels appear once the microphone is allowed, so read the list again when it starts.
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media) return;
    let alive = true;
    const refresh = async () => {
      const devices = listMicDevices(await media.enumerateDevices());
      if (alive) setMicDevices(devices);
    };
    void refresh();
    media.addEventListener('devicechange', refresh);
    return () => {
      alive = false;
      media.removeEventListener('devicechange', refresh);
    };
  }, [micActive]);

  const saveMicDevice = useCallback((id: string) => {
    micDeviceIdRef.current = id;
    setMicDeviceId(id);
    try {
      window.localStorage.setItem(MIC_DEVICE_STORAGE_KEY, id);
    } catch {
      // ignore storage errors
    }
  }, []);

  return { micDevices, micDeviceId, micDeviceIdRef, saveMicDevice };
}
