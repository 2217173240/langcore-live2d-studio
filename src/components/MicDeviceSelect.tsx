import type { MicDevice } from '../engine/micDevice';
import { useI18n } from '../i18n/translations';

interface MicDeviceSelectProps {
  devices: readonly MicDevice[];
  value: string;
  onChange: (id: string) => void;
}

export function MicDeviceSelect({ devices, value, onChange }: MicDeviceSelectProps) {
  const { t } = useI18n();
  if (devices.length < 2) return null;
  return (
    <label
      className="flex items-center justify-between gap-2 py-1 text-[11px] font-medium"
      style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
    >
      <span className="shrink-0">{t.micDevice}</span>
      <select
        data-mic-device=""
        value={devices.some((d) => d.id === value) ? value : ''}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="min-w-0 flex-1 h-7 px-2 rounded-[9px] text-[11px] truncate cursor-pointer"
        style={{
          background: 'var(--md-sys-color-surface-container)',
          color: 'var(--md-sys-color-on-surface)',
          border: '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        <option value="">{t.micDeviceDefault}</option>
        {devices.map((d) => (
          <option key={d.id} value={d.id}>
            {d.label}
          </option>
        ))}
      </select>
    </label>
  );
}
