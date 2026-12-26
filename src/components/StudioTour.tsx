import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/translations';

interface StudioTourProps {
  open: boolean;
  isMobile: boolean;
  onClose: (markDone: boolean) => void;
}

export const StudioTour: React.FC<StudioTourProps> = ({ open, isMobile, onClose }) => {
  const { t } = useI18n();
  const steps = useMemo(() => isMobile ? [
    { id: 'tabs', title: t.tourTabsTitle, body: t.tourTabsBody },
    { id: 'hud', title: t.tourHudTitle, body: t.tourMobileHudBody },
  ] : [
    { id: 'header', title: t.tourHeaderTitle, body: t.tourHeaderBody },
    { id: 'quick-actions', title: t.tourQuickTitle, body: t.tourQuickBody },
    { id: 'dock', title: t.tourDockTitle, body: t.tourDockBody },
    { id: 'stage', title: t.tourStageTitle, body: t.tourStageBody },
    { id: 'inspector', title: t.tourInspectorTitle, body: t.tourInspectorBody },
    { id: 'hud', title: t.tourHudTitle, body: t.tourHudBody },
    { id: 'workshop', title: t.tourWorkshopTitle, body: t.tourWorkshopBody },
  ], [isMobile, t]);
  const dialog = useRef<HTMLDialogElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(0);
  const [hole, setHole] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    setIndex(0);
    el.showModal();
    return () => el.close();
  }, [open]);

  const current = Math.min(index, steps.length - 1);
  const step = steps[current];

  // The Back button disappears on step one. Keep keyboard navigation inside the opened tour.
  useLayoutEffect(() => {
    if (open && current === 0) next.current?.focus({ preventScroll: true });
  }, [open, current]);

  useLayoutEffect(() => {
    if (!open || !step) return;
    const measure = () => {
      if (step.id === 'stage') {
        const padL = 288;
        const padR = 328;
        const padT = 88;
        const padB = 88;
        setHole({
          x: padL,
          y: padT,
          w: Math.max(120, window.innerWidth - padL - padR),
          h: Math.max(120, window.innerHeight - padT - padB),
        });
        return;
      }
      const el = document.querySelector(`[data-tour="${step.id}"]`);
      if (!el) {
        setHole(null);
        return;
      }
      const r = el.getBoundingClientRect();
      setHole({
        x: Math.max(8, r.left - 8),
        y: Math.max(8, r.top - 8),
        w: Math.min(window.innerWidth - 16, r.width + 16),
        h: Math.min(window.innerHeight - 16, r.height + 16),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, step]);

  if (!open || !step) return null;

  const last = current >= steps.length - 1;
  const cardTop =
    step.id === 'stage' && hole
      ? Math.max(12, hole.y + hole.h / 2 - 72)
      : hole && hole.y + hole.h + 168 < window.innerHeight
        ? hole.y + hole.h + 12
        : hole && hole.y > 180
          ? Math.max(12, hole.y - 156)
          : Math.max(12, window.innerHeight / 2 - 70);
  const cardLeft = Math.min(
    Math.max(12, (hole ? hole.x : 12)),
    Math.max(12, window.innerWidth - 332),
  );
  // Both phone steps point to bottom controls. Keep the entire highlighted row uncovered.
  const compact = isMobile && window.innerWidth >= 556 && window.innerHeight < 360;
  const placement = isMobile && hole ? {
    left: 'max(12px, env(safe-area-inset-left))',
    right: 'max(12px, env(safe-area-inset-right))',
    marginInline: 'auto',
    maxWidth: compact ? 760 : 340,
    bottom: `calc(100dvh - ${hole.y}px + 6px)`,
    maxHeight: `calc(${hole.y - 6}px - max(8px, env(safe-area-inset-top)))`,
  } : {
    left: cardLeft,
    width: 'min(320px, calc(100vw - 24px))',
    top: Math.max(12, Math.min(cardTop, window.innerHeight - 222)),
    maxHeight: 'calc(100dvh - 24px)',
  };

  return (
    <dialog ref={dialog} className="studio-tour" aria-labelledby="studio-tour-title" aria-describedby="studio-tour-body"
      onCancel={() => onClose(true)} onKeyDown={(e) => e.stopPropagation()}>
      <div
        className="absolute inset-0"
        style={{
          background: hole
            ? undefined
            : 'rgba(10, 15, 28, 0.48)',
        }}
        onClick={() => onClose(true)}
      />
      {hole && (
        <div
          className="absolute rounded-[18px] pointer-events-none"
          style={{
            left: hole.x,
            top: hole.y,
            width: hole.w,
            height: hole.h,
            boxShadow: '0 0 0 9999px rgba(10, 15, 28, 0.48)',
            border: '1.5px solid var(--md-sys-color-primary)',
          }}
        />
      )}
      <div
        className={`absolute rounded-[18px] hig-material-elevated flex gap-3 palette-enter ${
          compact ? 'items-start px-3 py-1 justify-between' : 'p-3.5 flex-col'
        }`}
        style={{
          ...placement,
          background: 'var(--md-sys-color-surface-container-lowest)',
          overflowY: 'auto',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div aria-live="polite" aria-atomic="true" className="leading-tight">
          <p className="inline mr-2 text-[10.5px] font-medium text-[var(--md-sys-color-on-surface-variant)]">
            {current + 1} / {steps.length}
          </p>
          <h2 id="studio-tour-title" className="inline text-[14px] font-semibold">
            {step.title}
          </h2>
          <p id="studio-tour-body" className={`text-[13px] leading-snug text-[var(--md-sys-color-on-surface-variant)] ${compact ? '' : 'mt-1'}`}>
            {step.body}
          </p>
        </div>
        <div className={`flex shrink-0 items-center justify-between gap-2 ${compact ? 'self-center' : ''}`}>
          <button
            type="button"
            onClick={() => onClose(true)}
            className="md3-interactive min-h-11 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container-high)',
              color: 'var(--md-sys-color-on-surface)',
            }}
          >
            {t.tourSkip}
          </button>
          {index > 0 && (
            <button type="button" onClick={() => setIndex(current - 1)}
              className="md3-interactive ml-auto min-h-11 px-2 rounded-full text-xs font-medium cursor-pointer">
              {t.tourPrevious}
            </button>
          )}
          <button
            ref={next}
            type="button"
            onClick={() => {
              if (last) onClose(true);
              else setIndex((i) => i + 1);
            }}
            className="md3-interactive min-h-11 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-primary)',
              color: 'var(--md-sys-color-on-primary)',
            }}
          >
            {last ? t.tourDone : t.tourNext}
          </button>
        </div>
      </div>
    </dialog>
  );
};
