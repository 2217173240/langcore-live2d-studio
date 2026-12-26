import { useI18n } from '../i18n/translations';

interface HoldPoseToggleProps {
  enabled: boolean;
  onToggle: () => void;
}

export function HoldPoseToggle({ enabled, onToggle }: HoldPoseToggleProps) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={onToggle}
      className="md3-interactive w-full min-h-8 max-lg:min-h-11 px-2 rounded-[11px] flex items-center justify-between gap-2 text-left text-[11px] font-medium cursor-pointer"
      style={{
        background: 'var(--md-sys-color-surface-container)',
        color: 'var(--md-sys-color-on-surface)',
        border: '1px solid var(--md-sys-color-outline-variant)',
      }}
    >
      <span>{t.holdLastPose}</span>
      <span
        className="relative w-9 h-5 rounded-full transition-colors shrink-0"
        style={{
          background: enabled
            ? 'var(--md-sys-color-primary)'
            : 'var(--md-sys-color-surface-container-highest)',
        }}
      >
        <span
          className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform"
          style={{ transform: enabled ? 'translateX(16px)' : 'translateX(0)' }}
        />
      </span>
    </button>
  );
}
