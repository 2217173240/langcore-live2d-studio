import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { Locale } from '../i18n/translations';

export interface RetryableLazy<T extends ComponentType<any>> {
  /** Returns the current React.lazy component instance. */
  getComponent(): LazyExoticComponent<T>;
  /** Current retry generation counter (pass as React key to remount after a failed chunk). */
  getAttempt(): number;
  /** Recreates React.lazy so a previously rejected import promise can be retried cleanly. */
  reset(): LazyExoticComponent<T>;
}

export interface RetryableLazyOptions {
  /** Named export inside the dynamically imported chunk (defaults to `'default'`). */
  exportName?: string;
  lazyImpl?: <C extends ComponentType<any>>(
    factory: () => Promise<{ default: C }>
  ) => LazyExoticComponent<C>;
  importUrl?: (url: string) => Promise<Record<string, unknown>>;
  baseHref?: string;
}

const FAILED_MODULE_URL_RE = /https?:\/\/[^\s'"()]+?\.(?:m?js)(?:\?[^\s'"()]*)?/i;

/**
 * Extracts a same-origin `.js`/`.mjs` module URL from browser dynamic import error messages
 * (e.g. Chromium's `Failed to fetch dynamically imported module: https://.../Chunk-abc.js`).
 */
export function extractFailedModuleUrl(
  err: unknown,
  baseHref: string | undefined = typeof globalThis.location !== 'undefined'
    ? globalThis.location.href
    : undefined
): string | null {
  if (!baseHref) return null;
  const message =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err ?? '');
  const match = message.match(FAILED_MODULE_URL_RE);
  if (!match) return null;
  try {
    const base = new URL(baseHref);
    const parsed = new URL(match[0], base);
    if (parsed.origin !== base.origin) return null;
    if (!/\.(?:m?js)$/i.test(parsed.pathname)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Appends/updates a `chunk_retry` query parameter to bypass Chromium's cached failed ES module entry. */
export function withChunkRetryQuery(url: string, attempt: number): string {
  const parsed = new URL(url);
  parsed.searchParams.set('chunk_retry', String(attempt));
  return parsed.href;
}

const defaultImportUrl = (url: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ url) as Promise<Record<string, unknown>>;

/**
 * Wraps `React.lazy` so a rejected dynamic `import()` chunk (e.g. transient network drop
 * or recoverable 404/503) can be retried locally without reloading the page. On retry,
 * appends a same-origin `?chunk_retry=N` query param when the browser cached the failed
 * ES module specifier.
 */
export function createRetryableLazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  options: RetryableLazyOptions = {}
): RetryableLazy<T> {
  const {
    exportName = 'default',
    lazyImpl = lazy,
    importUrl = defaultImportUrl,
    baseHref,
  } = options;

  let attempt = 0;
  let lastFailedUrl: string | null = null;

  const makeFactory = (currentAttempt: number) => async (): Promise<{ default: T }> => {
    if (currentAttempt > 0 && lastFailedUrl) {
      const bustedUrl = withChunkRetryQuery(lastFailedUrl, currentAttempt);
      const mod = await importUrl(bustedUrl);
      const resolved = (exportName === 'default' ? mod.default : mod[exportName]) as T | undefined;
      if (resolved) {
        lastFailedUrl = null;
        return { default: resolved };
      }
    }
    try {
      const result = await load();
      lastFailedUrl = null;
      return result;
    } catch (err) {
      const failedUrl = extractFailedModuleUrl(err, baseHref);
      if (failedUrl) {
        lastFailedUrl = failedUrl;
      }
      throw err;
    }
  };

  let current = lazyImpl(makeFactory(attempt));

  return {
    getComponent() {
      return current;
    },
    getAttempt() {
      return attempt;
    },
    reset() {
      attempt += 1;
      current = lazyImpl(makeFactory(attempt));
      return current;
    },
  };
}

export interface LazyChunkCopy {
  loading: string;
  errorTitle: string;
  errorBody: string;
  staleChunkHint: string;
  privacySafeNote: string;
  reloadConfirmTitle: string;
  reloadConfirmBody: string;
  reloadConfirmAction: string;
  reloadCancelAction: string;
  retry: string;
  reload: string;
  dismiss: string;
}

export const LAZY_CHUNK_COPY: Record<Locale, LazyChunkCopy> = {
  'zh-CN': {
    loading: '正在加载组件…',
    errorTitle: '组件加载失败',
    errorBody:
      '可能是网络中断或应用已发布新版本。「重试」会保留当前未保存的编辑；「刷新页面」可加载最新版，但会丢失未保存的内存更改。',
    staleChunkHint: '重试仍未加载成功，旧版本部署文件可能已被替换。请先确认是否需要保留当前状态，再决定是否刷新页面。',
    privacySafeNote: '隐私模式仍保持开启，未关闭本地摄像头保护。',
    reloadConfirmTitle: '确认刷新页面？',
    reloadConfirmBody: '刷新会重新加载应用并丢失当前未保存的内存编辑（姿态、图层透明度、未保存导出状态等）。',
    reloadConfirmAction: '确认刷新',
    reloadCancelAction: '返回',
    retry: '重试',
    reload: '刷新页面',
    dismiss: '关闭',
  },
  'zh-TW': {
    loading: '正在載入元件…',
    errorTitle: '元件載入失敗',
    errorBody:
      '可能是網路中斷或應用已發佈新版本。「重試」會保留目前未儲存的編輯；「重新整理」可載入最新版，但會遺失未儲存的記憶體變更。',
    staleChunkHint: '重試仍未載入成功，舊版本部署檔案可能已被替換。請先確認是否需要保留目前狀態，再決定是否重新整理。',
    privacySafeNote: '隱私模式仍保持開啟，未關閉本地攝影機保護。',
    reloadConfirmTitle: '確認重新整理頁面？',
    reloadConfirmBody: '重新整理會重新載入應用並遺失目前未儲存的記憶體編輯（姿態、圖層透明度、未儲存匯出狀態等）。',
    reloadConfirmAction: '確認重新整理',
    reloadCancelAction: '返回',
    retry: '重試',
    reload: '重新整理',
    dismiss: '關閉',
  },
  en: {
    loading: 'Loading panel…',
    errorTitle: 'Failed to load panel',
    errorBody:
      'The connection may have dropped or a new version was deployed. Retry keeps your current in-memory edits; reloading fetches the latest version but discards unsaved changes.',
    staleChunkHint:
      'Retry failed again — this stale deploy asset may have been removed. Review any unsaved work before reloading.',
    privacySafeNote: 'Privacy Mode remains ON and protected until you explicitly confirm.',
    reloadConfirmTitle: 'Reload the page?',
    reloadConfirmBody:
      'Reloading restarts the studio and discards unsaved in-memory edits (pose adjustments, layer tweaks, or pending export state).',
    reloadConfirmAction: 'Reload anyway',
    reloadCancelAction: 'Cancel',
    retry: 'Retry',
    reload: 'Reload',
    dismiss: 'Close',
  },
  ja: {
    loading: 'パネルを読み込み中…',
    errorTitle: 'パネルの読み込みに失敗しました',
    errorBody:
      '通信エラーまたはアプリ更新の可能性があります。「再試行」では未保存の編集内容が保持されます。「再読み込み」は最新版を取得しますが、未保存の変更は失われます。',
    staleChunkHint:
      '再試行でも読み込めませんでした。古いデプロイ資産が削除された可能性があります。未保存の内容を確認してから再読み込みしてください。',
    privacySafeNote: 'プライバシーモードはオンのまま保護されています。',
    reloadConfirmTitle: 'ページを再読み込みしますか？',
    reloadConfirmBody:
      '再読み込みするとアプリが再起動され、未保存の編集内容（ポーズ調整・レイヤー設定・未保存の書き出し状態など）は失われます。',
    reloadConfirmAction: '再読み込みする',
    reloadCancelAction: '戻る',
    retry: '再試行',
    reload: '再読み込み',
    dismiss: '閉じる',
  },
  ko: {
    loading: '패널을 불러오는 중…',
    errorTitle: '패널을 불러오지 못했습니다',
    errorBody:
      '네트워크가 끊어졌거나 새 버전이 배포되었을 수 있습니다. 「다시 시도」는 현재 메모리의 편집 내용을 유지하지만, 「새로고침」은 최신 버전을 불러오면서 저장되지 않은 변경 사항을 지웁니다.',
    staleChunkHint:
      '다시 시도해도 불러오지 못했습니다. 이전 배포 파일이 교체되었을 수 있으니 저장되지 않은 작업을 확인한 뒤 새로고침하세요.',
    privacySafeNote: '프라이버시 모드는 계속 켜진 상태로 보호됩니다.',
    reloadConfirmTitle: '페이지를 새로고침할까요?',
    reloadConfirmBody:
      '새로고침하면 스튜디오가 다시 시작되며 저장되지 않은 메모리 편집 내용(포즈, 레이어 조정, 내보내기 상태 등)이 사라집니다.',
    reloadConfirmAction: '그래도 새로고침',
    reloadCancelAction: '취소',
    retry: '다시 시도',
    reload: '새로고침',
    dismiss: '닫기',
  },
};
