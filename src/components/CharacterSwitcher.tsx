import React, { useState } from 'react';
import {
  CHARACTER_PACKS,
  resolvePackCopy,
} from '../characters/registry';
import type { CharacterId, CharacterPack } from '../characters/types';
import { useI18n } from '../i18n/translations';

interface CharacterSwitcherProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  compact?: boolean;
  loading?: boolean;
}

const CharacterAvatar: React.FC<{ pack: CharacterPack; label: string; size?: number }> = React.memo(
  ({ pack, label, size = 20 }) => {
    const [srcIdx, setSrcIdx] = useState(0);
    const candidates = pack.avatar.candidates;

    if (srcIdx >= candidates.length) {
      return (
        <span
          className="rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0"
          style={{ width: size, height: size, background: pack.accent }}
        >
          {label.slice(0, 1)}
        </span>
      );
    }

    const isIconBadge = pack.avatar.badgeStyle === 'icon' && srcIdx === 0;

    return (
      <span
        className="rounded-full overflow-hidden flex items-center justify-center shrink-0"
        style={{
          width: size,
          height: size,
          border: `1.5px solid ${pack.accent}`,
          background: isIconBadge
            ? 'radial-gradient(circle at 35% 30%, #1d3b8a 0%, #0b1428 100%)'
            : 'var(--md-sys-color-surface-container-highest)',
        }}
      >
        <img
          src={candidates[srcIdx]}
          alt={label}
          onError={() => setSrcIdx((i) => i + 1)}
          className={
            isIconBadge
              ? 'w-[86%] h-[86%] object-contain'
              : 'w-full h-full object-cover object-top'
          }
        />
      </span>
    );
  }
);

export const CharacterSwitcher: React.FC<CharacterSwitcherProps> = React.memo(
  ({ activeCharacterId, onSelectCharacter, compact = false, loading = false }) => {
    const { locale, t } = useI18n();
    if (CHARACTER_PACKS.length <= 1) return null;

    return (
      <div
        role="radiogroup"
        aria-label={t.switchCharacter}
        className="inline-flex items-center p-0.5 rounded-full gap-0.5 shrink-0"
        style={{
          background: 'var(--md-sys-color-surface-container-high)',
          border: '1px solid var(--md-sys-color-outline-variant)',
        }}
        title={`${t.switchCharacter} (M)`}
      >
        {CHARACTER_PACKS.map((pack) => {
          const active = pack.id === activeCharacterId;
          const copy = resolvePackCopy(pack, locale);

          return (
            <button
              key={pack.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => {
                if (!active) onSelectCharacter(pack.id);
              }}
              title={`${copy.name} · ${copy.tagline} (M)`}
              className={`md3-interactive relative flex items-center rounded-full font-medium cursor-pointer whitespace-nowrap ${
                compact ? 'h-7 px-1.5 gap-1 text-[11px]' : 'h-7.5 pl-1 pr-2.5 gap-1.5 text-[11.5px]'
              }`}
              style={{
                background: active ? 'var(--md-sys-color-surface-container-lowest)' : 'transparent',
                color: active
                  ? 'var(--md-sys-color-on-surface)'
                  : 'var(--md-sys-color-on-surface-variant)',
                boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
              }}
            >
              <CharacterAvatar key={pack.id} pack={pack} label={copy.name} size={compact ? 18 : 20} />
              <span className={compact ? 'hidden sm:inline font-semibold' : 'font-semibold'}>
                {copy.name}
              </span>
              {active &&
                (loading ? (
                  <span
                    className="w-2.5 h-2.5 rounded-full border-[1.5px] border-t-transparent animate-spin shrink-0"
                    style={{ borderColor: `${pack.accent} transparent ${pack.accent} ${pack.accent}` }}
                  />
                ) : (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: pack.accent }}
                  />
                ))}
            </button>
          );
        })}
        {!compact && (
          <kbd className="studio-kbd ml-0.5 mr-1 hidden xl:inline-flex" aria-hidden="true">
            M
          </kbd>
        )}
      </div>
    );
  }
);
