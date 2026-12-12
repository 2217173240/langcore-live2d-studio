import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  FolderGit2,
  Loader2,
  Palette,
  Play,
  Plus,
  Puzzle,
  Ribbon,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n/translations';
import { StudioSlider } from '../components/StudioSlider';
import type { CharacterId } from '../characters/types';
import { resolvePackCopy } from '../characters/registry';
import {
  ACCESSORY_ANCHORS,
  ACCESSORY_LIMITS,
  PLACEMENT_RANGE,
  type AccessoryAnchor,
} from '../accessories/accessoryProtocol';
import { ACCESSORY_COPY } from '../accessories/accessoryI18n';
import {
  probeImageDimensions,
  resolveRepoAccessoryName,
  type RepoAccessoryItem,
} from '../accessories/githubAccessoryRepo';
import {
  DEFAULT_PLACEMENT,
  MAX_WORN_ACCESSORIES,
  newLocalAccessoryKey,
  wearWhenReady,
  type WornAccessory,
} from '../accessories/userAccessories';
import {
  PACKAGE_TEMPLATE_REPO_SPEC,
  PACKAGE_TEMPLATE_REPO_URL,
  resolveLocalizedText,
  type DeclarativeExpressionPreset,
  type DeclarativeMotionPreset,
  type DeclarativeStageTheme,
  type LoadedGitHubPackage,
  type LoadedSandboxPlugin,
} from './packageProtocol';
import { EXTENSION_HUB_COPY } from './packageI18n';

export interface ExtensionHubPanelProps {
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  packages: readonly LoadedGitHubPackage[];
  loadingRepo: boolean;
  repoError: { spec: string; detail?: string } | null;
  onLoadRepo: (spec: string) => Promise<void>;
  onUnloadRepo: (repoSpec: string) => void;
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  onAddCharacterToStage: (id: CharacterId) => void;
  worn: readonly WornAccessory[];
  pendingWear?: React.RefObject<boolean>;
  onChangeWorn: (updater: (prev: WornAccessory[]) => WornAccessory[]) => void;
  activeMotionKey: string | null;
  onPlayMotion: (motion: DeclarativeMotionPreset) => void;
  onStopMotion: () => void;
  onTriggerDeclarativeExpression: (expr: DeclarativeExpressionPreset) => void;
  activeThemeKey: string | null;
  onApplyStageTheme: (theme: DeclarativeStageTheme | null) => void;
  runningSandboxKeys: ReadonlySet<string>;
  onRequestRunSandbox: (plugin: LoadedSandboxPlugin) => void;
  onStopSandbox: (pluginKey: string) => void;
  onNotify?: (msg: string) => void;
}

type HubTab = 'repo' | 'wearing' | 'installed';

const primary = { background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)' };
const text = { color: 'var(--md-sys-color-on-surface)' };
const muted = { color: 'var(--md-sys-color-on-surface-variant)' };
const accent = { color: primary.background };
const high = { background: 'var(--md-sys-color-surface-container-high)', ...text };
const surface = { background: 'var(--md-sys-color-surface-container)' };
const tinted = { background: 'var(--md-sys-color-primary-container)', color: 'var(--md-sys-color-on-primary-container)' };
const elevated = { background: 'var(--md-sys-color-surface-container-lowest)' };
const card = { ...surface, border: '1px solid var(--md-sys-color-outline-variant)' };
const selected = { ...surface, border: '1.5px solid var(--md-sys-color-primary)' };
const option = { ...elevated, ...text, border: card.border };
const anchorOption = { ...elevated, ...muted };
const cardStack = 'rounded-[14px] p-2.5 flex flex-col gap-2';

function SectionTitle({ icon: Icon, title }: { icon: typeof Puzzle; title: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={text}>
      <Icon className="w-3.5 h-3.5" style={accent} />
      <span>{title}</span>
    </div>
  );
}

function AnchorPicker({ value, onChange, compact = false }: {
  value: AccessoryAnchor;
  onChange: (anchor: AccessoryAnchor) => void;
  compact?: boolean;
}) {
  const { locale } = useI18n();
  const labels = ACCESSORY_COPY[locale].anchors;
  return (
    <div className="flex items-center gap-1">
      {ACCESSORY_ANCHORS.map(anchor => (
        <button key={anchor} type="button" onClick={() => onChange(anchor)}
          className={compact
            ? 'h-6 px-2 rounded-full text-[10.5px] font-medium cursor-pointer'
            : 'h-6 px-2.5 rounded-full text-[11px] font-medium cursor-pointer'}
          style={value === anchor ? primary : anchorOption}>
          {labels[anchor]}
        </button>
      ))}
    </div>
  );
}

// An adjustment only changes one worn item. Keep all other slider trees intact.
const WornItem = React.memo(function WornItem({ item, onChangeWorn }: {
  item: WornAccessory;
  onChangeWorn: ExtensionHubPanelProps['onChangeWorn'];
}) {
  const { locale } = useI18n();
  const labels = ACCESSORY_COPY[locale];
  const change = (patch: Partial<WornAccessory>) =>
    onChangeWorn(prev => prev.map(w => w.key === item.key ? { ...w, ...patch } : w));
  const { offset, minSize, maxSize } = PLACEMENT_RANGE;
  const controls = [
    ['x', labels.posX, -offset, offset, 0],
    ['y', labels.posY, -offset, offset, 0],
    ['size', labels.size, minSize, maxSize, DEFAULT_PLACEMENT[item.anchor].size],
  ] as const;
  return (
    <div className={cardStack} style={card}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <img src={item.src} alt={item.name} className="w-7 h-7 rounded-md object-contain shrink-0" style={elevated} />
          <span className="text-[12px] font-medium truncate" style={text}>{item.name}</span>
        </div>
        <button type="button" onClick={() => onChangeWorn(prev => prev.filter(w => w.key !== item.key))}
          aria-label={EXTENSION_HUB_COPY[locale].takeOff}
          className="w-7 h-7 rounded-full flex items-center justify-center cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
          style={muted}>
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      <AnchorPicker value={item.anchor} onChange={anchor => change({ anchor })} />
      {controls.map(([key, label, min, max, defaultValue]) => (
        <StudioSlider key={key} label={label} value={item.placement[key]}
          min={min} max={max} step={0.05} defaultValue={defaultValue}
          onChange={value => change({ placement: { ...item.placement, [key]: value } })} />
      ))}
    </div>
  );
});

export const ExtensionHubPanel: React.FC<ExtensionHubPanelProps> = React.memo(
  (props) => {
    const { packages, worn, onChangeWorn, loadingRepo, repoError, isMobile, onClose, onNotify } = props;
    const { locale, t } = useI18n();
    const copy = EXTENSION_HUB_COPY[locale];
    const accCopy = ACCESSORY_COPY[locale];
    const [tab, setTab] = useState<HubTab>('repo');
    const [repoInput, setRepoInput] = useState(packages[0]?.repo.spec || PACKAGE_TEMPLATE_REPO_SPEC);
    const [selectedPkgSpec, setSelectedPkgSpec] = useState<string | null>(null);
    const [localAnchor, setLocalAnchor] = useState<AccessoryAnchor>('head');
    const [pending, setPending] = useState<string[]>([]);
    const localInputRef = useRef<HTMLInputElement | null>(null);

    const limit = accCopy.limitReached.replace('{max}', String(MAX_WORN_ACCESSORIES));
    const completed = useRef<WornAccessory[]>([]);
    const { pendingWear } = props;
    const mounted = useRef(false);
    useLayoutEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        if (pendingWear) pendingWear.current = false;
      };
    }, [pendingWear]);

    // React can replay a state updater. Notify and release a rejected draft only after the commit.
    useLayoutEffect(() => {
      if (pendingWear) pendingWear.current = pending.length > 0;
      for (const item of completed.current.splice(0)) {
        const local = item.src.startsWith('blob:');
        if (worn.some(w => w.key === item.key && w.src === item.src)) {
          if (local) setTab('wearing');
        } else {
          if (local) URL.revokeObjectURL(item.src);
          onNotify?.(limit);
        }
      }
    }, [pendingWear, pending, worn, limit, onNotify]);

    if (!props.open) return null;

    const activePkg = packages.find(p => p.repo.spec === selectedPkgSpec) ?? packages.at(-1);
    const shareSpecs = packages.map(p => p.repo.spec).join(',');
    const tabs = [
      ['repo', copy.tabRepo],
      ['wearing', `${copy.tabWearing} (${worn.length})`],
      ['installed', `${copy.tabInstalled} (${packages.length})`],
    ] as const;

    async function handleSubmitRepo(spec: string) {
      const trimmed = spec.trim();
      if (!trimmed) return;
      setRepoInput(trimmed);
      await props.onLoadRepo(trimmed);
      setSelectedPkgSpec(null);
    }

    async function tryOn(item: Pick<WornAccessory, 'key' | 'name' | 'src' | 'anchor' | 'placement'>, local: boolean) {
      if (pendingWear) pendingWear.current = true;
      setPending(prev => [...prev, item.key]);
      const dims = await probeImageDimensions(item.src).catch(() => null);
      const invalid = !dims || (local && Math.min(dims.width, dims.height) < ACCESSORY_LIMITS.minDimension);
      if (!mounted.current || invalid) {
        if (local) URL.revokeObjectURL(item.src);
        if (!mounted.current) return;
        onNotify?.(local ? accCopy.localInvalid : accCopy.repoLoadFailed.replace('{msg}', item.src));
      } else {
        const ready: WornAccessory = {
          ...item, libraryId: null,
          width: Math.min(dims.width, ACCESSORY_LIMITS.maxDimension),
          height: Math.min(dims.height, ACCESSORY_LIMITS.maxDimension),
        };
        completed.current.push(ready);
        onChangeWorn(wearWhenReady(ready));
      }
      setPending(prev => prev.filter(key => key !== item.key));
    }

    function handleToggleWear(item: RepoAccessoryItem, active: boolean) {
      if (active) {
        onChangeWorn(prev => prev.filter(w => w.key !== item.key));
        return;
      }
      const { key, src, anchor, placement } = item;
      void tryOn({ key, src, anchor, placement: { ...placement }, name: resolveRepoAccessoryName(item, locale) }, false);
    }

    function handlePickLocalPng(e: React.ChangeEvent<HTMLInputElement>) {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (!file) return;
      if (file.type !== 'image/png' && !file.name.toLowerCase().endsWith('.png')) {
        onNotify?.(accCopy.localInvalid);
        return;
      }
      void tryOn({
        key: newLocalAccessoryKey(),
        name: file.name.replace(/\.png$/i, '').slice(0, ACCESSORY_LIMITS.maxNameLength) || 'PNG',
        src: URL.createObjectURL(file),
        anchor: localAnchor,
        placement: { ...DEFAULT_PLACEMENT[localAnchor] },
      }, true);
    }

    function presetButton(
      preset: DeclarativeExpressionPreset | DeclarativeMotionPreset | DeclarativeStageTheme,
      icon: React.ReactNode, run: () => void, active?: boolean,
    ) {
      const label = resolveLocalizedText(preset.label, preset.labels, locale);
      return (
        <button key={preset.key} type="button" aria-pressed={active} onClick={run}
          className="md3-interactive h-7 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
          style={active ? primary : option}>
          {icon}
          <span>{'icon' in preset ? `${preset.icon} ${label}` : label}</span>
        </button>
      );
    }

    return (
      <section
        data-extension-hub=""
        aria-label={copy.title}
        className={`pointer-events-auto fixed z-50 rounded-[20px] p-3.5 flex flex-col gap-3 ${
          isMobile
            ? 'left-2.5 right-2.5 bottom-[calc(max(10px,env(safe-area-inset-bottom))+68px)] max-h-[min(calc(100dvh-150px-env(safe-area-inset-bottom)-env(safe-area-inset-top)),580px)]'
            : 'top-[68px] right-4 w-[392px] max-h-[calc(100vh-96px)]'
        }`}
        style={{
          background: 'var(--md-sys-color-surface-container-lowest)',
          border: '1px solid var(--md-sys-color-outline-variant)',
          boxShadow: 'var(--hig-shadow-lg)',
        }}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Puzzle className="w-4 h-4 shrink-0" style={accent} />
            <h2 className="text-[13.5px] font-semibold truncate" style={text}>
              {copy.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={copy.close}
            className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer shrink-0 hover:bg-black/5 dark:hover:bg-white/10"
            style={muted}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div
          className="grid grid-cols-3 gap-1 p-1 rounded-full shrink-0"
          style={surface}
        >
          {tabs.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
              className="h-7 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer truncate px-2"
              style={tab === id ? primary : muted}>
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div key={tab} className="overflow-y-auto overscroll-contain min-h-0 flex-1 flex flex-col gap-3 pr-0.5">
          {tab === 'repo' && (
            <>
              <details className="rounded-[12px] px-2.5 py-2 text-xs leading-relaxed shrink-0 bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface-variant)]">
                <summary className="cursor-pointer font-semibold">
                  <AlertTriangle className="inline-block w-3.5 h-3.5 mr-1 text-[var(--md-sys-color-primary)]" />
                  {copy.disclaimerTitle}
                </summary>
                <p className="mt-1">{copy.disclaimerBody}</p>
              </details>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSubmitRepo(repoInput);
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  aria-label={copy.repoPlaceholder}
                  autoCapitalize="none"
                  spellCheck={false}
                  value={repoInput}
                  onChange={(e) => setRepoInput(e.target.value)}
                  placeholder={copy.repoPlaceholder}
                  className="flex-1 min-w-0 h-11 px-3 rounded-full text-base lg:text-[13px] focus-visible:outline-2"
                  style={{
                    background: 'var(--md-sys-color-surface-container)',
                    color: 'var(--md-sys-color-on-surface)',
                    border: '1px solid var(--md-sys-color-outline-variant)',
                  }}
                />
                <button
                  type="submit"
                  disabled={loadingRepo || !repoInput.trim()}
                  className="md3-interactive h-11 px-3.5 rounded-full text-[12px] font-medium cursor-pointer shrink-0 disabled:opacity-50"
                  style={primary}
                >
                  {loadingRepo ? copy.repoLoading : copy.repoLoad}
                </button>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => void handleSubmitRepo(PACKAGE_TEMPLATE_REPO_SPEC)}
                  className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline cursor-pointer"
                  style={accent}
                >
                  <FolderGit2 className="w-3.5 h-3.5" />
                  <span>{copy.repoLoadTemplate}</span>
                </button>
                <a
                  href={PACKAGE_TEMPLATE_REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 hover:underline"
                  style={muted}
                >
                  <span>{copy.repoUseTemplate}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              {repoError && repoError.spec === repoInput.trim() && (
                <div role="alert"
                  className="rounded-[12px] px-3 py-2 text-[11.5px]"
                  style={{
                    background: 'var(--md-sys-color-error-container)',
                    color: 'var(--md-sys-color-on-error-container)',
                  }}
                >
                  {repoError.detail ? t.repoFailed : t.repoInvalid}
                  {repoError.detail && (
                    <details className="mt-1 [overflow-wrap:anywhere]">
                      <summary className="cursor-pointer py-1">{t.errorDetails}</summary>
                      {repoError.detail}
                    </details>
                  )}
                </div>
              )}

              {loadingRepo && (
                <div className="flex items-center justify-center gap-2 py-6 text-[12px]" style={muted}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{copy.repoLoading}</span>
                </div>
              )}

              {!loadingRepo && activePkg && (
                <div className="flex flex-col gap-3">
                  {/* Repo header bar */}
                  <div className="flex items-center justify-between gap-2 text-[11px] px-0.5">
                    <a
                      href={activePkg.repo.repoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold hover:underline truncate"
                      style={text}
                    >
                      {activePkg.repo.spec}
                    </a>
                    {activePkg.license && (
                      <span className="shrink-0" style={muted}>
                        {activePkg.license}
                      </span>
                    )}
                  </div>

                  {activePkg.characters.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <SectionTitle icon={UserRound} title={copy.sectionCharacters} />
                      {activePkg.characters.map(pack => {
                        const label = resolvePackCopy(pack, locale);
                        const active = props.activeCharacterId === pack.id;
                        const src = pack.avatar.candidates[0];
                        return (
                          <div key={pack.id} className="rounded-[14px] p-2.5 flex items-center justify-between gap-2.5"
                            style={active ? selected : card}>
                            <div className="flex items-center gap-2.5 min-w-0">
                              {src && (
                                <img src={src} alt={label.name}
                                  className="w-10 h-10 rounded-[10px] object-contain shrink-0 bg-white/80 dark:bg-black/20 p-0.5" />
                              )}
                              <div className="min-w-0">
                                <div className="text-[12px] font-semibold truncate" style={text}>{label.name}</div>
                                <div className="text-[10.5px] truncate" style={muted}>{label.tagline}</div>
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button type="button" onClick={() => props.onSelectCharacter(pack.id)}
                                className="md3-interactive h-7 px-2.5 rounded-full text-[11px] font-medium cursor-pointer"
                                style={active ? tinted : primary}>
                                {active ? copy.activeCharacter : copy.useCharacter}
                              </button>
                              <button type="button" onClick={() => props.onAddCharacterToStage(pack.id)}
                                aria-label={copy.addToStage} data-tooltip={copy.addToStage} style={high}
                                className="md3-interactive w-7 h-7 rounded-full flex items-center justify-center cursor-pointer">
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {activePkg.accessories.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <SectionTitle icon={Ribbon} title={copy.sectionAccessories} />
                      <div className="grid grid-cols-2 gap-2">
                        {activePkg.accessories.map(item => {
                          const active = worn.some(w => w.key === item.key);
                          const busy = pending.includes(item.key);
                          const displayName = resolveRepoAccessoryName(item, locale);
                          return (
                            <div key={item.key} className="rounded-[14px] p-2 flex flex-col gap-1.5" style={active ? selected : card}>
                              <div className="aspect-square rounded-[10px] flex items-center justify-center overflow-hidden p-2" style={elevated}>
                                <img src={item.src} alt={displayName} className="max-w-full max-h-full object-contain" loading="lazy" />
                              </div>
                              <div className="text-[11.5px] font-medium truncate" style={text}>{displayName}</div>
                              <button type="button" disabled={busy} onClick={() => handleToggleWear(item, active)}
                                className="md3-interactive h-7 rounded-full text-[11px] font-medium cursor-pointer disabled:opacity-50"
                                style={active ? high : primary}>
                                {busy ? '…' : active ? copy.takeOff : copy.wear}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {activePkg.plugins.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <SectionTitle icon={Puzzle} title={copy.sectionPlugins} />
                      {activePkg.plugins.map(plugin => {
                        const declarative = plugin.kind === 'declarative';
                        const running = !declarative && props.runningSandboxKeys.has(plugin.key);
                        return (
                          <div key={plugin.key} className={cardStack} style={running ? selected : card}>
                            <div className={declarative
                              ? 'flex items-center justify-between gap-2'
                              : 'flex items-start justify-between gap-2'}>
                              <div className="min-w-0">
                                <div className="text-[12px] font-semibold truncate" style={text}>
                                  {resolveLocalizedText(plugin.name, plugin.names, locale)}
                                </div>
                                {plugin.description && (
                                  <div className="text-[10.5px] line-clamp-2" style={muted}>{plugin.description}</div>
                                )}
                              </div>
                              {declarative ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0" style={tinted}>
                                  <ShieldCheck className="w-3 h-3" />
                                  {copy.pluginDeclarativeBadge}
                                </span>
                              ) : (
                                <span className="text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0"
                                  style={running ? primary : { ...high, ...muted }}>
                                  {running ? copy.pluginActiveBadge : copy.pluginPendingBadge}
                                </span>
                              )}
                            </div>

                            {declarative ? (
                              <>
                                {plugin.expressions.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {plugin.expressions.map(expr => presetButton(expr,
                                      <Sparkles className="w-3 h-3" style={accent} />,
                                      () => props.onTriggerDeclarativeExpression(expr)))}
                                  </div>
                                )}
                                {plugin.motions.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {plugin.motions.map(motion => {
                                      const playing = props.activeMotionKey === motion.key;
                                      const Icon = playing ? Square : Play;
                                      return presetButton(motion, <Icon className="w-3 h-3" />,
                                        () => playing ? props.onStopMotion() : props.onPlayMotion(motion), playing);
                                    })}
                                  </div>
                                )}
                                {plugin.themes.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5">
                                    {plugin.themes.map(theme => {
                                      const active = props.activeThemeKey === theme.key;
                                      return presetButton(theme, <Palette className="w-3 h-3" />,
                                        () => props.onApplyStageTheme(active ? null : theme), active);
                                    })}
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="flex items-center justify-between gap-2">
                                <a href={plugin.sourceUrl} target="_blank" rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] hover:underline" style={muted}>
                                  <span>{copy.viewSource}</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                                <button type="button" style={running ? high : primary}
                                  onClick={() => running ? props.onStopSandbox(plugin.key) : props.onRequestRunSandbox(plugin)}
                                  className="md3-interactive h-7 px-3 rounded-full text-[11px] font-medium cursor-pointer">
                                  {running ? copy.stopPlugin : copy.trustAndRun}
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {shareSpecs && (
                    <div className="text-[10.5px] px-0.5" style={muted}>
                      {copy.shareHint(shareSpecs)}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {tab === 'wearing' && (
            <div className="flex flex-col gap-3">
              <div className={cardStack} style={card}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-semibold" style={text}>{accCopy.tabLocal}</span>
                  <AnchorPicker value={localAnchor} onChange={setLocalAnchor} compact />
                </div>
                <input ref={localInputRef} type="file" accept="image/png" className="hidden" onChange={handlePickLocalPng} />
                <button type="button" onClick={() => localInputRef.current?.click()} style={primary}
                  className="md3-interactive h-8 px-3 rounded-full text-[11.5px] font-medium cursor-pointer inline-flex items-center justify-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{accCopy.localPick}</span>
                </button>
              </div>

              {!worn.length && (
                <div className="text-center py-6 text-[12px]" style={muted}>{accCopy.wearingEmpty}</div>
              )}
              {worn.map(item => <WornItem key={item.key} item={item} onChangeWorn={onChangeWorn} />)}
              {worn.length >= MAX_WORN_ACCESSORIES && (
                <div className="text-[11px] text-center" style={muted}>{limit}</div>
              )}
            </div>
          )}

          {tab === 'installed' && (
            <div className="flex flex-col gap-2">
              {packages.length === 0 ? (
                <div className="text-center py-6 text-[12px] leading-relaxed" style={muted}>
                  {copy.installedEmpty}
                </div>
              ) : (
                packages.map((pkg) => (
                  <div
                    key={pkg.repo.spec}
                    className="rounded-[14px] p-2.5 flex items-center justify-between gap-2"
                    style={card}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPkgSpec(pkg.repo.spec);
                        setTab('repo');
                      }}
                      className="min-w-0 text-left cursor-pointer"
                    >
                      <div className="text-[12px] font-semibold truncate" style={text}>
                        {resolveLocalizedText(pkg.name, pkg.names, locale)}
                      </div>
                      <div className="text-[10.5px] truncate" style={muted}>
                        {pkg.repo.spec} · {pkg.characters.length}C / {pkg.accessories.length}A / {pkg.plugins.length}P
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onUnloadRepo(pkg.repo.spec)}
                      aria-label={copy.removeRepo}
                      className="md3-interactive h-7 px-2.5 rounded-full text-[11px] font-medium cursor-pointer shrink-0"
                      style={high}
                    >
                      {copy.removeRepo}
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </section>
    );
  }
);
