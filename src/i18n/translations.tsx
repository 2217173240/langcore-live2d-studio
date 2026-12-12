import ZH_CN from './zh-CN';
import type { CommandTab } from '../components/commandMenu';
import type { Md3Backdrop } from '../stage/md3Backdrops';
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type {
  Live2DPartMeta,
  ParamGroupId,
  ParamId,
  RenderOptions,
  TrackingMode,
} from '../types/live2d';

export type Locale = 'zh-CN' | 'zh-TW' | 'en' | 'ja' | 'ko';

export interface LocaleMeta {
  id: Locale;
  nativeName: string;
  shortCode: string;
  htmlLang: string;
}

export const LOCALES: LocaleMeta[] = [
  { id: 'zh-CN', nativeName: '简体中文', shortCode: '简', htmlLang: 'zh-CN' },
  { id: 'zh-TW', nativeName: '繁體中文', shortCode: '繁', htmlLang: 'zh-TW' },
  { id: 'en', nativeName: 'English', shortCode: 'EN', htmlLang: 'en' },
  { id: 'ja', nativeName: '日本語', shortCode: '日', htmlLang: 'ja' },
  { id: 'ko', nativeName: '한국어', shortCode: '한', htmlLang: 'ko' },
];

const STORAGE_KEY = 'live2d-studio-locale';

export function detectInitialLocale(): Locale {
  if (typeof window === 'undefined') return 'zh-CN';
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY) as Locale | null;
    if (saved && LOCALES.some((l) => l.id === saved)) return saved;
  } catch {
    // ignore storage errors
  }
  const nav = (navigator.language || 'zh-CN').toLowerCase();
  if (nav.startsWith('zh-tw') || nav.startsWith('zh-hk') || nav.startsWith('zh-hant')) return 'zh-TW';
  if (nav.startsWith('zh')) return 'zh-CN';
  if (nav.startsWith('ja')) return 'ja';
  if (nav.startsWith('ko')) return 'ko';
  return 'en';
}

// The base dictionary defines the string keys. Keep labels tied to the actual Studio controls.
export interface Labels {
  bgColors: Record<Md3Backdrop['id'], string>;
  commandGroup: Record<CommandTab, string>;
  paramGroups: Record<ParamGroupId, string>;
  paramLabels: Record<ParamId, string>;
  exprNames: Record<string, string>;
}
export type TranslationDict = Omit<typeof ZH_CN, keyof Labels> & Labels;

const available: Partial<Record<Locale, TranslationDict>> = { 'zh-CN': ZH_CN };
const dictionaries = {
  'zh-TW': () => import('./zh-TW'),
  en: () => import('./en'),
  ja: () => import('./ja'),
  ko: () => import('./ko'),
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  t: TranslationDict;
  getBgLabel: (bg: RenderOptions['backgroundStyle']) => string;
  getModeLabel: (mode: TrackingMode, compact?: boolean) => string;
  getPartLabel: (part: Live2DPartMeta) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [request, select] = useState(() => ({ id: detectInitialLocale(), save: false }));
  const [shown, show] = useState(() => ({ locale: request.id, t: available[request.id] }));
  const [failed, setFailed] = useState(false);

  // Keep the live stage mounted during a switch. Only the last choice may change the UI or storage.
  useEffect(() => {
    const { id, save } = request;
    if (!save && id === 'zh-CN') return;
    let cancelled = false;
    const load = async () => {
      if (id !== 'zh-CN' && !available[id]) {
        try {
          available[id] = (await dictionaries[id]()).default;
        } catch (error) {
          if (cancelled) return;
          console.error('Could not load language', id, error);
          setFailed(true);
          if (!save) show({ locale: 'zh-CN', t: ZH_CN });
          return;
        }
      }
      if (cancelled) return;
      show({ locale: id, t: available[id] });
      setFailed(false);
      if (save) {
        try {
          window.localStorage.setItem(STORAGE_KEY, id);
        } catch {
          // Browsing without storage still permits language changes.
        }
      }
    };
    // A failed dynamic import may be cached for the page's lifetime. Wait out a known outage.
    if (save && !available[id] && !navigator.onLine) {
      window.addEventListener('online', load, { once: true });
    } else void load();
    return () => {
      cancelled = true;
      window.removeEventListener('online', load);
    };
  }, [request]);

  const { locale, t } = shown;
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);

  const value = useMemo<I18nContextValue | null>(() => {
    if (!t) return null;
    return {
      locale,
      setLocale: id => select({ id, save: true }),
      t,
      getBgLabel: (bg) => {
        if (bg === 'studio') return t.bgStudio;
        if (bg === 'dark') return t.bgDark;
        if (bg === 'transparent') return t.bgTransparent;
        if (bg === 'image') return t.bgImage;
        if (bg === 'md3') return t.bgMd3;
        return t.bgChroma;
      },
      getModeLabel: (mode, compact = false) => {
        if (mode === 'cursor') return compact ? t.modeCursorShort : t.modeCursor;
        if (mode === 'gyro') return compact ? t.modeGyroShort : t.modeGyro;
        if (mode === 'demo') return t.modeDemo;
        if (mode === 'webcam') return compact && locale === 'ja' ? t.tracking : t.modeWebcam;
        return t.modeManual;
      },
      getPartLabel: (part) => {
        if (locale === 'zh-CN' || locale === 'zh-TW') {
          return part.nameZh.replace(/（[^）]*）/g, '').trim();
        }
        return part.name;
      },
    };
  }, [locale, t]);

  const clean = useMemo(() => {
    if (typeof location === 'undefined') return false;
    const query = new URLSearchParams(location.search);
    return query.get('mode') === 'pet' || ['1', 'true'].includes(query.get('obs') ?? '');
  }, []);
  if (!value) return clean ? null : (
    <div role="status" className="fixed inset-0 flex items-center justify-center">
      <progress aria-label={LOCALES.find(item => item.id === locale)?.nativeName} />
    </div>
  );
  return (
    <I18nContext.Provider value={value}>
      {children}
      {failed && !clean && <div role="alert" className="fixed z-[100] top-20 left-1/2 -translate-x-1/2 px-4 py-2 rounded-xl hig-material">
        <button type="button" onClick={() => window.location.reload()}>{value.t.reloadTool}</button>
      </div>}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
