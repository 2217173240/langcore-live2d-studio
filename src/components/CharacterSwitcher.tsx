import React, { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ExternalLink, LoaderCircle, X } from 'lucide-react';
import banana from '../../docs/nano-banana.svg';
import {
  getAllCharacterPacks,
  resolvePackCopy,
  subscribeCharacterPacks,
} from '../characters/registry';
import type { CharacterId, CharacterPack } from '../characters/types';
import { useI18n } from '../i18n/translations';
import { SLOT_COPY, copyAntigravityPrompt } from '../workshop/antigravityPrompt';
import { AntigravityCopiedDialog } from './AntigravityCopiedDialog';

interface CharacterSwitcherProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  compact?: boolean;
  loading?: boolean;
}

function navigateCards(event: React.KeyboardEvent<HTMLDivElement>) {
  if (!event.key.startsWith('Arrow')) return;
  const grid = event.currentTarget;
  const buttons = Array.from(grid.querySelectorAll('button'));
  const current = buttons.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  const step = { ArrowUp: -columns, ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1 };
  event.preventDefault();
  buttons[current + step[event.key as keyof typeof step]]?.focus();
}

function Portrait({ pack, name }: { pack: CharacterPack; name: string }) {
  const [index, setIndex] = useState(0);
  const src = pack.avatar.candidates[index];
  return src ? (
    <img src={src} alt="" draggable={false} className="size-full object-contain"
      onError={() => setIndex((i) => i + 1)} />
  ) : (
    <span aria-hidden="true" className="font-semibold">{Array.from(name)[0]}</span>
  );
}

export const CharacterSwitcher: React.FC<CharacterSwitcherProps> = React.memo(
  ({ activeCharacterId, onSelectCharacter, compact = false, loading = false }) => {
    const { locale, t } = useI18n();
    const slot = SLOT_COPY[locale];
    const [promptOpen, setPromptOpen] = useState(false);
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const allPacks = useSyncExternalStore(subscribeCharacterPacks, getAllCharacterPacks, getAllCharacterPacks);
    const selected = allPacks.find((pack) => pack.id === activeCharacterId) ?? allPacks[0];
    const copy = resolvePackCopy(selected, locale);

    useLayoutEffect(() => {
      const panel = dialog.current;
      const anchor = trigger.current;
      if (!open || !panel || !anchor) return;
      const position = () => {
        const rect = anchor.getBoundingClientRect();
        const top = rect.bottom + 10;
        panel.style.top = top + 'px';
        panel.style.maxHeight = `calc(100dvh - ${top + 12}px - env(safe-area-inset-bottom))`;
        panel.style.left = Math.max(10, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 10)) + 'px';
      };
      panel.showModal();
      position();
      const active = panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      active?.focus({ preventScroll: true });
      active?.scrollIntoView({ block: 'nearest' });
      window.addEventListener('resize', position);
      return () => {
        window.removeEventListener('resize', position);
        panel.close();
      };
    }, [open]);

    const handleCopySlot = async () => {
      setOpen(false);
      if (await copyAntigravityPrompt(locale)) setPromptOpen(true);
    };

    return (
      <>
        <button
          ref={trigger}
          type="button"
          className={`character-trigger md3-interactive ${compact ? 'h-9' : 'h-10'}`}
          aria-label={`${t.switchCharacter} · ${copy.name}`}
          data-tooltip={t.switchCharacter}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <span className="size-7 rounded-full overflow-hidden grid place-items-center shrink-0"
            style={{ backgroundColor: `color-mix(in srgb, ${selected.accent} 18%, transparent)` }}>
            <Portrait key={selected.id} pack={selected} name={copy.name} />
          </span>
          <span className="truncate">{copy.name}</span>
          {loading ? <LoaderCircle size={16} className="animate-spin shrink-0" /> : <ChevronDown size={16} className="shrink-0" />}
        </button>
        {open && createPortal(
          <dialog ref={dialog} aria-labelledby={titleId} className="character-picker hig-material-elevated"
            onCancel={() => setOpen(false)}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              if (event.target === event.currentTarget) setOpen(false);
            }}
          >
            <div className="flex items-center gap-2 px-4 pt-3 pb-2">
              <h2 id={titleId} className="text-base font-semibold">{t.switchCharacter}</h2>
              <span className="text-sm opacity-60 tabular-nums">{allPacks.length}</span>
              <button type="button" className="md3-interactive ml-auto grid size-9 place-items-center rounded-full cursor-pointer"
                aria-label={t.closePanel} onClick={() => setOpen(false)}><X size={19} /></button>
            </div>
            <div className="character-grid" onKeyDown={navigateCards}>
              {allPacks.map((pack) => {
                const active = selected.id === pack.id;
                const { name } = resolvePackCopy(pack, locale);
                const credit = pack.creator ?? (pack.remoteSource && {
                  name: pack.remoteSource.author,
                  url: pack.remoteSource.repoUrl,
                });
                const creditLabel = credit && `${name} · ${pack.creator ? t.creator : t.packSource} · ${credit.name}`;
                return (
                  <div key={pack.id} className="character-card" data-active={active}>
                    <button type="button" aria-pressed={active} className="block w-full cursor-pointer"
                      onClick={() => {
                        setOpen(false);
                        if (!active) onSelectCharacter(pack.id);
                      }}>
                      <span className="character-portrait" style={{ backgroundColor: `color-mix(in srgb, ${pack.accent} 16%, transparent)` }}>
                        <Portrait pack={pack} name={name} />
                      </span>
                      <span className="block truncate py-2 px-1">{name}</span>
                      {active && <span className="character-check"><Check size={15} strokeWidth={3} /></span>}
                    </button>
                    {credit && (
                      <a href={credit.url} target="_blank" rel="noopener noreferrer"
                        className="character-credit" title={creditLabel} aria-label={creditLabel}>
                        <span>{credit.name}</span>
                        <ExternalLink size={12} className="shrink-0" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                );
              })}
              <button type="button" className="character-card character-apply" aria-label={slot.label} aria-description={slot.title}
                onClick={() => void handleCopySlot()}>
                <span className="character-portrait">
                  <img className="character-banana" src={banana} alt="" />
                </span>
                <span className="block truncate py-2 px-1">{slot.label}</span>
              </button>
            </div>
          </dialog>,
          document.body
        )}
        <AntigravityCopiedDialog open={promptOpen} onClose={() => setPromptOpen(false)} />
      </>
    );
  }
);
