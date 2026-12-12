import { ChevronDown, Palette } from 'lucide-react';
import { useI18n } from '../i18n/translations';
import { MD3_BACKDROPS, md3BackdropLabel, type Md3Backdrop } from '../stage/md3Backdrops';

interface Props {
  expanded?: boolean;
  current: Md3Backdrop | null;
  onSelect: (id: string) => void;
  onRestore?: () => void;
}

export function Md3BackdropSelect({ expanded, current, onSelect, onRestore }: Props) {
  const { t } = useI18n();
  return (
    <label
      className="md3-interactive relative flex shrink-0 items-center justify-center gap-1 rounded-full border h-8.5 px-2 pointer-coarse:min-h-11 focus-within:outline-2 focus-within:outline-offset-2"
      data-tooltip={current ? `${t.bgMd3Select} · ${t.bgColors[current.id]} ${current.color}` : t.bgMd3Select}
      style={{
        borderColor: 'var(--md-sys-color-outline-variant)',
        background: current ? 'var(--md-sys-color-primary-container)' : 'var(--md-sys-color-surface-container)',
        color: current ? 'var(--md-sys-color-on-primary-container)' : 'var(--md-sys-color-on-surface-variant)',
      }}
    >
      {current ? (
        <span className="size-4 rounded-full border" style={{ background: current.color, borderColor: 'var(--md-sys-color-outline)' }} />
      ) : <Palette size={16} />}
      {expanded && (current ? t.bgColors[current.id] : t.bgMd3)}
      <ChevronDown size={13} />
      <select
        aria-label={t.bgMd3Select}
        className="absolute inset-0 size-full opacity-0 cursor-pointer text-base"
        value={current?.id ?? ''}
        onKeyDown={(event) => event.stopPropagation()}
        onChange={(event) => {
          const id = event.currentTarget.value;
          if (id) onSelect(id);
          else onRestore?.();
        }}
      >
        <option value="" disabled={!current || !onRestore}>{current ? t.bgRestore : t.bgMd3Select}</option>
        {MD3_BACKDROPS.map((item) => (
          <option key={item.id} value={item.id} title={md3BackdropLabel(item)}>
            {t.bgColors[item.id]} · {item.color}
          </option>
        ))}
      </select>
    </label>
  );
}
