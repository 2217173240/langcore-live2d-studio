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
  privacySafeNote: string;
  retry: string;
  reload: string;
  dismiss: string;
}

export const LAZY_CHUNK_COPY: Record<Locale, LazyChunkCopy> = {
  'zh-CN': {
    loading: '正在加载组件…',
    errorTitle: '组件加载失败',
    errorBody: '可能是版本已更新或网络中断。当前编辑进度已保留，可重试或刷新页面。',
    privacySafeNote: '隐私模式仍保持开启，未关闭本地摄像头保护。',
    retry: '重试',
    reload: '刷新页面',
    dismiss: '关闭',
  },
  'zh-TW': {
    loading: '正在載入元件…',
    errorTitle: '元件載入失敗',
    errorBody: '可能是版本已更新或網路中斷。目前編輯進度已保留，可重試或重新整理頁面。',
    privacySafeNote: '隱私模式仍保持開啟，未關閉本地攝影機保護。',
    retry: '重試',
    reload: '重新整理',
    dismiss: '關閉',
  },
  en: {
    loading: 'Loading panel…',
    errorTitle: 'Failed to load panel',
    errorBody: 'The app may have updated or the connection dropped. Your current edits are preserved — retry or reload.',
    privacySafeNote: 'Privacy Mode remains ON and protected until you explicitly confirm.',
    retry: 'Retry',
    reload: 'Reload',
    dismiss: 'Close',
  },
  ja: {
    loading: 'パネルを読み込み中…',
    errorTitle: 'パネルの読み込みに失敗しました',
    errorBody: 'アプリの更新または通信エラーが発生しました。現在の編集内容は保持されています。再試行するかページを再読み込みしてください。',
    privacySafeNote: 'プライバシーモードはオンのまま保護されています。',
    retry: '再試行',
    reload: '再読み込み',
    dismiss: '閉じる',
  },
  ko: {
    loading: '패널을 불러오는 중…',
    errorTitle: '패널을 불러오지 못했습니다',
    errorBody: '앱이 업데이트되었거나 네트워크 연결이 끊어졌을 수 있습니다. 현재 작업 내용은 유지되며 다시 시도하거나 새로고침할 수 있습니다.',
    privacySafeNote: '프라이버시 모드는 계속 켜진 상태로 보호됩니다.',
    retry: '다시 시도',
    reload: '새로고침',
    dismiss: '닫기',
  },
};
