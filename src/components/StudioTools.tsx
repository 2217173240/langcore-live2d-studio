import { useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  Camera, ChevronDown, CircleHelp, Download, EyeOff, Globe, Grid3X3, Layers, Link2,
  Moon, Music2, Ribbon, Search, Sun, Upload, Users, X,
} from 'lucide-react';
import { LOCALES, useI18n, type Locale } from '../i18n/translations';
import { ACCESSORY_COPY } from '../accessories/accessoryI18n';
import { STAGE_COPY } from '../stage/stageI18n';
import type { Md3Backdrop } from '../stage/md3Backdrops';
import type { RenderOptions } from '../types/live2d';
import { Md3BackdropSelect } from './Md3BackdropSelect';
import type { MusicChoice } from './OptionMenu';
import {
  BilibiliLogoIcon, BILIBILI_URL, DiscordLogoIcon, DISCORD_URL, GitHubLogoIcon,
  GITHUB_REPO_URL, QQLogoIcon, QQ_GROUP_URL, XLogoIcon, X_POST_URL,
} from './BrandLinkWithGuide';

interface Props {
  mobile: boolean;
  online: string | null;
  theme: 'light' | 'dark';
  render: RenderOptions;
  backdrop: Md3Backdrop | null;
  music: MusicChoice;
  customMusic: boolean;
  castCount: number;
  accessoryCount: number;
  onRender: (patch: Partial<RenderOptions>) => void;
  onColor: (id: string) => void;
  onRestore: () => void;
  onUploadBackground: () => void;
  onMusic: (choice: MusicChoice) => void;
  onUploadMusic: () => void;
  onCast: () => void;
  onAccessories: () => void;
  onShare: () => void;
  onSnapshot: () => void;
  onExport: () => void;
  onImport: () => void;
  onTheme: () => void;
  onHide: () => void;
  onSearch: () => void;
  onTour: () => void;
  onClose: () => void;
}

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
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

export function ShareFallback({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Panel title={title} onClose={onClose}>
      <label className="text-sm">
        {t.copyManually}
        <textarea readOnly autoFocus value={url} rows={4} onFocus={(e) => e.target.select()}
          onClick={(e) => e.currentTarget.select()}
          className="mt-3 w-full rounded-xl bg-[var(--md-sys-color-surface-container)] p-3 text-base" />
      </label>
    </Panel>
  );
}

export function StudioTools(p: Props) {
  const { locale, setLocale, t, getBgLabel } = useI18n();
  const run = (action: () => void) => {
    p.onClose();
    action();
  };
  const sources = [
    [GITHUB_REPO_URL, 'GitHub', t.githubTooltip, <GitHubLogoIcon />],
    [BILIBILI_URL, 'Bilibili', t.biliTooltip, <BilibiliLogoIcon />],
    [X_POST_URL, 'X', t.xPostTooltip, <XLogoIcon />],
    [QQ_GROUP_URL, 'QQ', t.qqTooltip, <QQLogoIcon />],
    [DISCORD_URL, 'Discord', t.discordTooltip, <DiscordLogoIcon />],
  ] as const;
  return (
    <Panel title={t.moreTools} onClose={p.onClose}>
      <div className="tool-grid">
        <button type="button" className="tool-search" onClick={() => run(p.onSearch)}>
          <Search />{t.commandPalette}
        </button>
        <button type="button" onClick={() => run(p.onTour)}><CircleHelp />{t.tourReplay}</button>
      </div>
      {p.mobile && <>
        <h3>{t.tourStageTitle}</h3>
        <div className="tool-grid">
          <label><Layers /><span>{t.switchBg}
            <small className="block text-[var(--md-sys-color-on-surface-variant)]">{getBgLabel(p.render.backgroundStyle)}</small>
          </span><ChevronDown />
            <select aria-label={t.switchBg} value={p.render.backgroundStyle} onChange={(e) => {
              const style = e.target.value as RenderOptions['backgroundStyle'] | 'upload';
              run(() => style === 'upload' ? p.onUploadBackground() : p.onRender({ backgroundStyle: style }));
            }}>
              {(['studio', 'dark', 'transparent', 'chroma', 'image', 'md3'] as const).map((style) => {
                if (style === 'image' && !p.render.backgroundImageUrl) return null;
                if (style === 'md3' && !p.backdrop) return null;
                return <option key={style} value={style}>{getBgLabel(style)}</option>;
              })}
              <option value="upload">{t.uploadBg}</option>
            </select>
          </label>
          <Md3BackdropSelect current={p.backdrop} expanded onSelect={(id) => run(() => p.onColor(id))}
            onRestore={() => run(p.onRestore)} />
          <button type="button" data-stage-cast-toggle="" onClick={() => run(p.onCast)}>
            <Users />{STAGE_COPY[locale].castButton} · {p.castCount}
          </button>
          <button type="button" data-accessory-library-toggle="" onClick={() => run(p.onAccessories)}>
            <Ribbon />{ACCESSORY_COPY[locale].button} · {p.accessoryCount}
          </button>
          <label className="col-span-full"><Music2 />{t.music}
            <span className="text-[var(--md-sys-color-on-surface-variant)]">
              {p.music === 'off' ? t.musicOff : p.music === 'custom' ? t.musicCustom : t.musicDefault}
            </span>
            <ChevronDown />
            <select aria-label={t.music} value={p.music} onChange={(e) => {
              const choice = e.target.value as MusicChoice | 'upload';
              run(() => choice === 'upload' ? p.onUploadMusic() : p.onMusic(choice));
            }}>
              <option value="default">{t.musicDefault}</option>
              {p.customMusic && <option value="custom">{t.musicCustom}</option>}
              <option value="upload">{t.musicUpload}</option>
              <option value="off">{t.musicOff}</option>
            </select>
          </label>
        </div>
      </>}
      <h3>{t.saveAndShare}</h3>
      <div className="tool-grid">
        <button type="button" onClick={() => run(p.onSnapshot)}><Camera />{t.snapshot} · PNG</button>
        <button type="button" onClick={() => run(p.onShare)}><Link2 />{t.shareLink}</button>
        <button type="button" onClick={() => run(p.onExport)}><Download />{t.exportLook}</button>
        <button type="button" onClick={() => run(p.onImport)}><Upload />{t.importLook}</button>
      </div>
      <p className="text-xs mt-2 text-[var(--md-sys-color-on-surface-variant)]">{t.lookHint}</p>
      <h3>{t.displaySettings}</h3>
      <div className="tool-grid">
        <label><Globe />{LOCALES.find((l) => l.id === locale)?.nativeName}<ChevronDown />
          <select aria-label={t.switchLanguage} value={locale} onChange={(e) => setLocale(e.target.value as Locale)}>
            {LOCALES.map((l) => <option value={l.id} key={l.id}>{l.nativeName}</option>)}
          </select>
        </label>
        <button type="button" onClick={p.onTheme}>{p.theme === 'dark' ? <Sun /> : <Moon />}{t.toggleTheme}</button>
        <button type="button" aria-pressed={p.render.showMeshWireframe}
          onClick={() => run(() => p.onRender({ showMeshWireframe: !p.render.showMeshWireframe }))}>
          <Grid3X3 />{t.wireframe}
        </button>
        <button type="button" onClick={() => run(p.onHide)}><EyeOff />{t.hideChrome}</button>
      </div>
      <h3>{t.communityLinks} {p.online && <span className="font-normal"> · {p.online}</span>}</h3>
      <div className="tool-links">
        {sources.map(([href, name, title, icon]) => (
          <a key={href} href={href} target="_blank" rel="noopener noreferrer" title={title} aria-label={title}>
            {icon}{name}
          </a>
        ))}
      </div>
    </Panel>
  );
}
