import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useModalDialog } from '../hooks/useModalDialog';
import { useI18n } from '../i18n/translations';
import { selectCopyField } from '../utils/clipboard';

export function StudioDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useModalDialog(true);
  const { t } = useI18n();
  return (
    <dialog ref={ref} className="studio-tools hig-material-elevated" aria-label={title}
      onCancel={onClose} onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex items-center justify-between pl-5 pr-2 py-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button type="button" className="md3-interactive size-11 grid place-items-center rounded-full"
          aria-label={t.closePanel} onClick={onClose}><X size={19} /></button>
      </div>
      <div className="overflow-y-auto overscroll-contain px-4 pb-5">{children}</div>
    </dialog>
  );
}

export function ShareFallback({ url, title, note, onClose }: { url: string; title: string; note?: string; onClose: () => void }) {
  const { t } = useI18n();
  const field = useRef<HTMLTextAreaElement>(null);
  // The dialog must be open before the browser can focus the link.
  useLayoutEffect(() => field.current?.focus(), []);
  return (
    <StudioDialog title={title} onClose={onClose}>
      <label className="text-sm">
        {t.copyManually}
        {note && <span className="mt-2 block">{note}</span>}
        <textarea ref={field} readOnly value={url} rows={4} onFocus={selectCopyField}
          onClick={selectCopyField}
          className="mt-3 w-full rounded-xl bg-[var(--md-sys-color-surface-container)] p-3 text-base" />
      </label>
    </StudioDialog>
  );
}
