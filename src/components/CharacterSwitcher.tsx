import React, { useState, useSyncExternalStore } from 'react';
import {
  getAllCharacterPacks,
  resolvePackCopy,
  subscribeCharacterPacks,
} from '../characters/registry';
import type { CharacterId } from '../characters/types';
import { useI18n } from '../i18n/translations';
import { ChevronDown, LoaderCircle } from 'lucide-react';
import { SLOT_COPY, copyAntigravityPrompt } from '../workshop/antigravityPrompt';
import { AntigravityCopiedDialog } from './AntigravityCopiedDialog';

interface CharacterSwitcherProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  compact?: boolean;
  loading?: boolean;
}

export const CharacterSwitcher: React.FC<CharacterSwitcherProps> = React.memo(
  ({ activeCharacterId, onSelectCharacter, compact = false, loading = false }) => {
    const { locale, t } = useI18n();
    const slot = SLOT_COPY[locale];
    const [promptOpen, setPromptOpen] = useState(false);
    const allPacks = useSyncExternalStore(subscribeCharacterPacks, getAllCharacterPacks, getAllCharacterPacks);

    const handleCopySlot = async (): Promise<void> => {
      const ok = await copyAntigravityPrompt(locale);
      if (!ok) return;
      setPromptOpen(true);
    };

    const selected = allPacks.find((pack) => pack.id === activeCharacterId) ?? allPacks[0];
    const copy = resolvePackCopy(selected, locale);
    const chip = compact ? 'h-7 px-2.5 gap-1 text-[11px]' : 'h-7.5 px-2.5 gap-1.5 text-[11.5px]';

    return (
      <>
      <div
        className="inline-flex items-center p-0.5 rounded-full gap-0.5 shrink-0"
        style={{
          background: 'var(--md-sys-color-surface-container-high)',
          border: '1px solid var(--md-sys-color-outline-variant)',
        }}
      >
        <label
          data-tooltip={copy.tagline}
          className={`relative flex items-center rounded-full shadow-sm focus-within:ring-2 focus-within:ring-current ${chip}`}
          style={{ background: 'var(--md-sys-color-surface-container-lowest)', color: 'var(--md-sys-color-on-surface)' }}
        >
          <span className="max-w-20 truncate font-semibold" aria-hidden="true">{copy.name}</span>
          {loading ? <LoaderCircle size={13} className="animate-spin" /> : <ChevronDown size={13} />}
          <select
            aria-label={t.switchCharacter}
            value={selected.id}
            onChange={(event) => {
              const pack = allPacks.find((item) => item.id === event.currentTarget.value);
              if (pack) onSelectCharacter(pack.id);
            }}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer text-base"
          >
            {allPacks.map((pack) => (
              <option key={pack.id} value={pack.id}>{resolvePackCopy(pack, locale).name}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void handleCopySlot()}
          data-tooltip={slot.title}
          aria-label={slot.title}
          className={`md3-interactive slot-breathe relative flex items-center rounded-full font-medium cursor-pointer whitespace-nowrap shrink-0 ${chip}`}
          style={{
            background: 'var(--md-sys-color-primary)',
            color: 'var(--md-sys-color-on-primary)',
          }}
        >
          <span className="font-semibold">{slot.label}</span>
        </button>
      </div>
      <AntigravityCopiedDialog open={promptOpen} onClose={() => setPromptOpen(false)} />
      </>
    );
  }
);
