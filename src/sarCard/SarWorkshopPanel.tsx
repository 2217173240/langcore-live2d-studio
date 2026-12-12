// "My cards" tab of the Workshop shelf: the user's saved SAR cards, card art and effects, the ones published
// in loaded GitHub repos (langcore.json `sarCards`), and a guide for publishing your own the same way.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Download, FolderOpen, Github, Layers, Plus, Sparkles, Trash2, Upload, WandSparkles, X } from 'lucide-react';
import type { PackLocale } from '../characters/types';
import { PACKAGE_TEMPLATE_REPO_URL } from '../packages/packageProtocol';
import { parseGitHubRepoSpec } from '../accessories/githubAccessoryRepo';
import { SAR_WORKSHOP_COPY } from './sarWorkshopI18n';
import { FILE_SUFFIX, itemFileName, itemSlug, type SarItem, type SarItemKind } from './sarPresets';
import { deleteItem, downloadItem, importFiles, listItems, onItemsChange } from './sarWorkshopStore';

type Filter = SarItemKind | 'all';
const KIND_ICON = { card: WandSparkles, face: Layers, effect: Sparkles } as const;
const PUBLISH_DIR = 'sar-cards';
const NO_REMOTE: readonly SarItem[] = [];

interface Props {
  locale: PackLocale;
  placement: 'desktop' | 'mobile';
  /** Opens the SAR card, optionally with a workshop item on it. */
  onOpen: (itemId?: string) => void;
  /** Items from loaded GitHub packages. */
  remoteItems?: readonly SarItem[];
  /** Loads a GitHub package repo (shared with the extension hub). Resolves true on success. */
  onLoadRepo?: (spec: string) => Promise<boolean>;
  loadingRepo?: boolean;
}

export function SarWorkshopPanel({ locale, placement, onOpen, remoteItems = NO_REMOTE, onLoadRepo, loadingRepo = false }: Props) {
  const ws = SAR_WORKSHOP_COPY[locale];
  const [items, setItems] = useState<SarItem[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [note, setNote] = useState<string>('');
  const [repo, setRepo] = useState('');
  const [publishOpen, setPublishOpen] = useState(false);
  const [checkSpec, setCheckSpec] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    const refresh = () =>
      listItems()
        .then((all) => live && setItems(all))
        .catch(() => {
          if (!live) return;
          setItems([]);
          setNote(ws.storageFailed);
        });
    refresh();
    const off = onItemsChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, [ws.storageFailed]);

  // After a repo loads, say so if it publishes no cards (its characters / accessories still load as usual).
  useEffect(() => {
    if (!checkSpec) return;
    if (!remoteItems.some((i) => i.source?.repoSpec === checkSpec)) setNote(ws.repoNoCards(checkSpec));
    setCheckSpec(null);
  }, [checkSpec, remoteItems, ws]);

  const list = items ?? [];
  const pick = (all: readonly SarItem[]) => (filter === 'all' ? all : all.filter((i) => i.kind === filter));
  const shown = pick(list);
  const shownRemote = pick(remoteItems);
  const count = (k: Filter) => (k === 'all' ? list.length + remoteItems.length : [...list, ...remoteItems].filter((i) => i.kind === k).length);

  const onImport = async (files: FileList | null) => {
    if (!files?.length) return;
    const res = await importFiles(Array.from(files));
    const lines = res.failed.map((f) => ws.importFailed(f.file, f.reason === 'big' ? ws.tooBig : f.reason === 'newer' ? ws.newer : f.reason === 'storage' ? ws.storageFailed : ws.badFile));
    if (res.items.length) lines.unshift(ws.imported(res.items.length));
    setNote(lines.join('\n'));
  };

  const remove = async (it: SarItem) => {
    if (!window.confirm(ws.confirmDelete(it.name))) return;
    await deleteItem(it.id).catch(() => setNote(ws.storageFailed));
  };

  const loadRepo = async () => {
    const spec = repo.trim();
    if (!spec || !onLoadRepo) return;
    setNote('');
    if (await onLoadRepo(spec)) {
      setRepo('');
      setCheckSpec(parseGitHubRepoSpec(spec)?.spec ?? null);
    }
  };

  const pill = (active: boolean): React.CSSProperties =>
    active
      ? { background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)' }
      : { background: 'var(--md-sys-color-surface-container)', color: 'var(--md-sys-color-on-surface-variant)' };
  const outlined: React.CSSProperties = { ...pill(false), border: '1px solid var(--md-sys-color-outline-variant)' };
  const chip = 'md3-interactive h-7 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0';
  const iconBtn = 'md3-interactive w-6 h-6 rounded-full flex items-center justify-center cursor-pointer shrink-0';
  const grid = `grid gap-2 content-start items-start auto-rows-max ${placement === 'desktop' ? 'grid-cols-5' : 'grid-cols-3'}`;

  const tile = (it: SarItem) => {
    const Icon = KIND_ICON[it.kind];
    const remote = Boolean(it.source);
    return (
      <div key={it.id} className="group min-w-0 rounded-[12px] overflow-hidden flex flex-col" style={{ background: 'var(--md-sys-color-surface-container)' }}>
        <button
          type="button"
          onClick={() => onOpen(it.id)}
          className="relative block w-full aspect-[5/7] overflow-hidden cursor-pointer"
          style={{ background: '#0d1018' }}
          aria-label={`${ws.open} ${it.name}`}
        >
          {it.cover ? (
            <img src={it.cover} alt="" crossOrigin="anonymous" className="absolute inset-0 w-full h-full object-cover" draggable={false} />
          ) : (
            <Icon className="absolute inset-0 m-auto w-6 h-6 opacity-50 text-white" />
          )}
          <span className="absolute left-1 top-1 h-5 px-1.5 rounded-full text-[10px] font-medium inline-flex items-center gap-1" style={{ background: '#000a', color: '#fff' }}>
            {remote ? <Github className="w-3 h-3" /> : <Icon className="w-3 h-3" />}
            {ws.kinds[it.kind]}
          </span>
        </button>
        <span className="flex items-center gap-1 px-1.5 py-1 min-w-0">
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] font-medium truncate" style={{ color: 'var(--md-sys-color-on-surface)' }}>
              {it.name}
            </span>
            {(it.source || it.author) && (
              <span className="block text-[10px] truncate" style={{ color: 'var(--md-sys-color-primary)' }} title={it.source?.repoSpec}>
                {it.source ? (
                  <a href={`${it.source.repoUrl}`} target="_blank" rel="noopener noreferrer" className="hover:underline">
                    {it.author ?? it.source.repoSpec}
                  </a>
                ) : (
                  it.author
                )}
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => downloadItem(it)}
            className={iconBtn}
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
            aria-label={`${ws.exportFile} ${it.name}`}
            data-tooltip={ws.exportFile}
          >
            <Download className="w-3.5 h-3.5" />
          </button>
          {!remote && (
            <button
              type="button"
              onClick={() => void remove(it)}
              className={iconBtn}
              style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
              aria-label={`${ws.delete} ${it.name}`}
              data-tooltip={ws.delete}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </span>
      </div>
    );
  };

  return (
    <>
      <p className="text-[11px] leading-snug shrink-0" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
        {ws.localNote}
      </p>
      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        <button type="button" onClick={() => onOpen()} className={chip} style={pill(true)}>
          <Plus className="w-3.5 h-3.5" />
          {ws.create}
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} className={chip} style={outlined}>
          <FolderOpen className="w-3.5 h-3.5" />
          {ws.importFile}
        </button>
        <button type="button" onClick={() => setPublishOpen(true)} className={chip} style={outlined}>
          <Upload className="w-3.5 h-3.5" />
          {ws.publish}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={`${FILE_SUFFIX},application/json,.json`}
          multiple
          hidden
          onChange={(e) => {
            void onImport(e.target.files);
            e.target.value = '';
          }}
        />
      </div>
      {onLoadRepo && (
        <form
          className="flex items-center gap-1.5 shrink-0"
          onSubmit={(e) => {
            e.preventDefault();
            void loadRepo();
          }}
        >
          <Github className="w-4 h-4 shrink-0" style={{ color: 'var(--md-sys-color-on-surface-variant)' }} />
          <input
            type="text"
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            placeholder={ws.repoInput}
            aria-label={ws.repoInput}
            className="flex-1 min-w-0 h-7 px-2.5 rounded-full text-[11.5px] outline-none"
            style={{ background: 'var(--md-sys-color-surface-container)', color: 'var(--md-sys-color-on-surface)', border: '1px solid var(--md-sys-color-outline-variant)' }}
          />
          <button type="submit" disabled={loadingRepo || !repo.trim()} className={`${chip} disabled:opacity-50`} style={outlined}>
            {loadingRepo ? ws.loadingRepo : ws.loadRepo}
          </button>
        </form>
      )}
      <div className="flex flex-wrap items-center gap-1 shrink-0">
        {(['all', 'card', 'face', 'effect'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setFilter(k)}
            aria-pressed={filter === k}
            className="md3-interactive h-6 px-2.5 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
            style={pill(filter === k)}
          >
            {ws.kinds[k]} · {count(k)}
          </button>
        ))}
      </div>
      {note && (
        <p className="text-[11px] leading-snug whitespace-pre-wrap shrink-0" role="status" style={{ color: 'var(--md-sys-color-primary)' }}>
          {note}
        </p>
      )}
      <div className="overflow-y-auto min-h-0 flex flex-col gap-2">
        {items && shown.length === 0 && shownRemote.length === 0 ? (
          <p className="text-[11.5px] leading-relaxed py-3" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
            {ws.empty}
          </p>
        ) : (
          <div className={grid}>{shown.map(tile)}</div>
        )}
        {shownRemote.length > 0 && (
          <>
            <h3 className="text-[11.5px] font-semibold flex items-center gap-1.5 pt-1" style={{ color: 'var(--md-sys-color-on-surface)' }}>
              <Github className="w-3.5 h-3.5" />
              {ws.fromRepo}
            </h3>
            <div className={grid}>{shownRemote.map(tile)}</div>
          </>
        )}
      </div>
      {publishOpen && <PublishGuide ws={ws} items={list} onClose={() => setPublishOpen(false)} />}
    </>
  );
}

function PublishGuide({ ws, items, onClose }: { ws: (typeof SAR_WORKSHOP_COPY)[PackLocale]; items: SarItem[]; onClose: () => void }) {
  const [copied, setCopied] = useState<'snippet' | 'link' | null>(null);
  const files = useMemo(() => items.map((it) => ({ it, path: `${PUBLISH_DIR}/${itemFileName(it)}` })), [items]);
  const snippet = `"sarCards": [\n${files.map((f) => `  "${f.path}"`).join(',\n')}\n]`;
  const firstCard = files.find((f) => f.it.kind === 'card') ?? files[0];
  const link = `${location.origin}${location.pathname}?pkg=owner/repo${firstCard ? `&sar=${itemSlug(firstCard.path)}` : ''}`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const copy = async (what: 'snippet' | 'link', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      /* clipboard blocked: the text stays selectable */
    }
  };
  const exportAll = () => files.forEach((f, i) => setTimeout(() => downloadItem(f.it, f.path.slice(PUBLISH_DIR.length + 1)), i * 350));

  const code: React.CSSProperties = {
    background: 'var(--md-sys-color-surface-container)',
    color: 'var(--md-sys-color-on-surface)',
    border: '1px solid var(--md-sys-color-outline-variant)',
  };
  const btn = 'md3-interactive h-7 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0';

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4" style={{ background: '#0008' }} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section
        role="dialog"
        aria-modal="true"
        aria-label={ws.publishTitle}
        className="hig-material-elevated rounded-[20px] p-4 w-[min(560px,100%)] max-h-[90dvh] overflow-y-auto flex flex-col gap-3"
        style={{ border: '1px solid var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-surface)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold flex items-center gap-2">
            <Github className="w-4 h-4" />
            {ws.publishTitle}
          </h2>
          <button type="button" onClick={onClose} aria-label={ws.close} className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <ol className="list-decimal pl-5 flex flex-col gap-1.5 text-[12.5px] leading-relaxed" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
          {ws.publishSteps.map((s, i) => (
            <li key={i}>
              {s}
              {i === 0 && (
                <>
                  {' '}
                  <a href={PACKAGE_TEMPLATE_REPO_URL} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline" style={{ color: 'var(--md-sys-color-primary)' }}>
                    {ws.template}
                  </a>
                </>
              )}
            </li>
          ))}
        </ol>
        {files.length === 0 ? (
          <p className="text-[12px]" style={{ color: 'var(--md-sys-color-primary)' }}>
            {ws.nothingToPublish}
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium">{ws.snippet}</span>
              <span className="flex gap-1.5">
                <button type="button" onClick={exportAll} className={btn} style={code}>
                  <Download className="w-3.5 h-3.5" />
                  {ws.exportAll} · {files.length}
                </button>
                <button type="button" onClick={() => void copy('snippet', snippet)} className={btn} style={code}>
                  {copied === 'snippet' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied === 'snippet' ? ws.copied : ws.copy}
                </button>
              </span>
            </div>
            <pre className="text-[11.5px] leading-snug rounded-[10px] p-2.5 overflow-x-auto select-all" style={code}>
              {snippet}
            </pre>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium">{ws.shareLink}</span>
              <button type="button" onClick={() => void copy('link', link)} className={btn} style={code}>
                {copied === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied === 'link' ? ws.copied : ws.copy}
              </button>
            </div>
            <pre className="text-[11.5px] leading-snug rounded-[10px] p-2.5 overflow-x-auto select-all whitespace-pre-wrap break-all" style={code}>
              {link}
            </pre>
          </>
        )}
      </section>
    </div>,
    document.body
  );
}
