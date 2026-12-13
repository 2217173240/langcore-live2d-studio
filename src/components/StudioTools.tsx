import { copyTextToClipboard, selectCopyField } from '../utils/clipboard';
import { useRef, useState, type ReactNode } from 'react';
import { useModalDialog } from '../hooks/useModalDialog';
import {
  Camera, Check, ChevronDown, CircleHelp, Copy, Download, ExternalLink, EyeOff, Globe, Grid3X3, Layers, Link2,
  Moon, Music2, Ribbon, Sun, Upload, Users, X,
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
  GITHUB_REPO_URL, QQ_GROUP_URL, XLogoIcon, X_POST_URL,
} from './BrandLinkWithGuide';

const contacts = import.meta.glob<string>(['../../docs/qq-group.png', '../../docs/wechat-contact.jpg'], {
  eager: true, import: 'default',
});
const qqGroupImage = contacts['../../docs/qq-group.png'];
const weChatContact = contacts['../../docs/wechat-contact.jpg'];

interface Props {
  mobile: boolean;
  online: string | null;
  theme: 'light' | 'dark';
  render: RenderOptions;
  stageThemeLabel?: string;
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
  onTour: () => void;
  onClose: () => void;
}

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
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
  return (
    <Panel title={title} onClose={onClose}>
      <label className="text-sm">
        {t.copyManually}
        {note && <span className="mt-2 block">{note}</span>}
        <textarea readOnly autoFocus value={url} rows={4} onFocus={selectCopyField}
          onClick={selectCopyField}
          className="mt-3 w-full rounded-xl bg-[var(--md-sys-color-surface-container)] p-3 text-base" />
      </label>
    </Panel>
  );
}

export function WeChatContactDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Panel title={t.weChatTitle} onClose={onClose}>
      {weChatContact ? <div className="wechat-invite">
        <a className="wechat-image" href={weChatContact} target="_blank" rel="noopener noreferrer"
          aria-label={t.weChatAlt}>
          <img src={weChatContact} alt={t.weChatAlt} width="1092" height="1490" />
        </a>
        <div className="flex flex-col gap-3">
          <p className="text-sm leading-relaxed">{t.weChatGuide}</p>
          <p className="text-xs leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">{t.weChatPhone}</p>
          <div className="wechat-actions">
            <a className="md3-interactive" href={weChatContact} download="langcore-wechat.jpg">
              <Download size={16} />{t.weChatSave}
            </a>
            <a className="md3-interactive" href={weChatContact} target="_blank" rel="noopener noreferrer">
              {t.weChatOriginal}<ExternalLink size={15} />
            </a>
          </div>
        </div>
      </div> : (
        <a className="flex items-center gap-2 py-3 underline" href={GITHUB_REPO_URL + '/blob/main/docs/wechat-contact.jpg'}
          target="_blank" rel="noopener noreferrer">{t.weChatOriginal}<ExternalLink size={15} /></a>
      )}
    </Panel>
  );
}

const QQ_GROUP_NUMBER = '1137322972';

export function QQGroupDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [result, setResult] = useState<'copied' | 'manual' | null>(null);
  const number = useRef<HTMLTextAreaElement>(null);
  const copy = async () => {
    if (await copyTextToClipboard(QQ_GROUP_NUMBER)) {
      setResult('copied');
    } else if (number.current) {
      number.current.focus();
      selectCopyField({ currentTarget: number.current });
      setResult('manual');
    }
  };
  return (
    <Panel title={t.qqSupportTitle} onClose={onClose}>
      <div className={qqGroupImage ? 'qq-invite' : 'text-center'}>
        {qqGroupImage && <img src={qqGroupImage} alt={t.qqTooltip} width="1068" height="1472" />}
        <div className="flex flex-col gap-2.5">
          {qqGroupImage && <p className="text-[13px] leading-relaxed">{t.qqGuide}</p>}
          <textarea ref={number} rows={1} readOnly value={QQ_GROUP_NUMBER} aria-label={t.qqLabel}
            onFocus={selectCopyField} onClick={selectCopyField}
            className="w-full resize-none select-text text-center text-xl font-mono-num font-semibold tracking-wide" />
          <a className="md3-interactive" href={QQ_GROUP_URL} target="_blank" rel="noopener noreferrer">
            {t.qqJoin}<ExternalLink size={15} />
          </a>
          <button type="button" className="md3-interactive" onClick={() => void copy()}>
            {result === 'copied' ? <Check size={16} /> : <Copy size={16} />}{t.qqCopy}
          </button>
          <p role="status" className="text-xs text-[var(--md-sys-color-primary)]">
            {result === 'copied' ? t.qqCopied : result === 'manual' ? t.qqManual : ''}
          </p>
        </div>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
        {t.feedbackGuide}
      </p>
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
    [DISCORD_URL, 'Discord', t.discordTooltip, <DiscordLogoIcon />],
  ] as const;
  return (
    <Panel title={t.moreTools} onClose={p.onClose}>
      {p.mobile && <>
        <h3>{t.tourStageTitle}</h3>
        <div className="tool-grid">
          <label><Layers /><span>{t.switchBg}
            <small className="block text-[var(--md-sys-color-on-surface-variant)]">{p.stageThemeLabel ?? getBgLabel(p.render.backgroundStyle)}</small>
          </span><ChevronDown />
            <select aria-label={t.switchBg} value={p.stageThemeLabel ? 'theme' : p.render.backgroundStyle} onChange={(e) => {
              const style = e.target.value as RenderOptions['backgroundStyle'] | 'upload';
              run(() => style === 'upload' ? p.onUploadBackground() : p.onRender({ backgroundStyle: style }));
            }}>
              {p.stageThemeLabel && <option value="theme" disabled>{p.stageThemeLabel}</option>}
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
              {import.meta.env.HAS_DEFAULT_MUSIC && <option value="default">{t.musicDefault}</option>}
              {p.customMusic && <option value="custom">{t.musicCustom}</option>}
              <option value="upload">{t.musicUpload}</option>
              <option value="off">{t.musicOff}</option>
            </select>
          </label>
        </div>
      </>}
      <h3>{p.mobile ? t.saveAndShare : t.manageLooks}</h3>
      <div className="tool-grid">
        {p.mobile && <>
          <button type="button" onClick={() => run(p.onSnapshot)}><Camera />{t.snapshot} · PNG</button>
          <button type="button" onClick={() => run(p.onShare)}><Link2 />{t.shareLink}</button>
        </>}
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
        <button type="button" className="col-span-full" onClick={() => run(p.onTour)}><CircleHelp />{t.tourReplay}</button>
      </div>
      <h3>{t.communityLinks} {p.online && <span className="font-normal"> · {p.online}</span>}</h3>
      <div className="tool-links">
        {sources.map(([href, name, title, icon]) => (
          <a key={href} href={href} target="_blank" rel="noopener noreferrer" title={title} aria-label={title}>
            {icon}{name}
          </a>
        ))}
      </div>
      {import.meta.env.VITE_SOURCE_ZIP && (
        <a className="mt-2 flex min-h-11 items-center gap-2 text-xs text-[var(--md-sys-color-primary)] underline underline-offset-4"
          href="./downloads/README.txt" target="_blank" rel="noopener noreferrer">
          {t.sourceReadme}<ExternalLink size={14} aria-hidden="true" />
        </a>
      )}
    </Panel>
  );
}
