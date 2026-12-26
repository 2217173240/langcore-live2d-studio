import { Component, Suspense, useId, useState, type ComponentProps, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { useI18n } from '../i18n/translations';
import { createRetryableLazy, LAZY_CHUNK_COPY, type LazyChunkCopy } from './lazyChunkLoader';
import { PromptDialog } from './PromptDialog';

export interface LazyChunkBoundaryProps {
  variant: 'modal' | 'chrome';
  safetyNote?: string;
  onRetry: () => void;
  onDismiss?: () => void;
  children: ReactNode;
}

interface BoundaryProps extends LazyChunkBoundaryProps {
  titleId: string;
  copy: LazyChunkCopy;
}

interface BoundaryState {
  failed: boolean;
  confirmReload: boolean;
  retried: boolean;
}

const button = 'md3-interactive min-h-10 px-3 rounded-full text-[12px] font-medium cursor-pointer bg-[var(--md-sys-color-surface-container-high)]';

class LazyChunkErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false, confirmReload: false, retried: false };

  static getDerivedStateFromError() {
    return { failed: true, confirmReload: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn('Lazy chunk failed to load:', error, info.componentStack);
  }

  private retry = () => {
    this.props.onRetry();
    this.setState({ failed: false, confirmReload: false, retried: true });
  };

  private dismiss = () => {
    if (this.state.confirmReload) {
      this.setState({ confirmReload: false });
      return;
    }
    // 下次打开要重新请求，不能复用已拒绝的 React.lazy。
    if (this.state.failed) this.props.onRetry();
    this.props.onDismiss?.();
  };

  private fallback() {
    const { variant, copy, titleId, safetyNote, onDismiss } = this.props;
    const { failed, confirmReload, retried } = this.state;
    const modal = variant === 'modal' || confirmReload;
    const content = failed ? (
      <div
        role="alert"
        data-lazy-chunk-state="error"
        data-lazy-chunk-reload-confirm={confirmReload || undefined}
        className="flex flex-col gap-2.5"
      >
        <p id={titleId} className="text-[13px] font-semibold leading-snug">
          {confirmReload ? copy.reloadConfirmTitle : copy.errorTitle}
        </p>
        <p className="text-[12px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
          {confirmReload ? copy.reloadConfirmBody : copy.errorBody}
        </p>
        {retried && !confirmReload && (
          <p data-lazy-chunk-stale-hint="true" className="text-[12px] text-[var(--md-sys-color-error)]">
            {copy.staleChunkHint}
          </p>
        )}
        {safetyNote && (
          <p className="text-[12px] font-medium px-2.5 py-1.5 rounded-[10px] bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
            {safetyNote}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {confirmReload ? (
            <>
              <button type="button" className={button} onClick={this.dismiss}>{copy.reloadCancelAction}</button>
              <button
                type="button"
                className={button}
                style={{ background: 'var(--md-sys-color-error)', color: 'var(--md-sys-color-on-error, #fff)' }}
                onClick={() => window.location.reload()}
              >
                {copy.reloadConfirmAction}
              </button>
            </>
          ) : (
            <>
              {onDismiss && <button type="button" className={button} onClick={this.dismiss}>{copy.dismiss}</button>}
              <button type="button" className={button} onClick={() => this.setState({ confirmReload: true })}>
                {copy.reload}
              </button>
              <button
                type="button"
                className={button}
                style={{ background: 'var(--md-sys-color-primary)', color: 'var(--md-sys-color-on-primary)' }}
                onClick={this.retry}
              >
                {copy.retry}
              </button>
            </>
          )}
        </div>
      </div>
    ) : (
      <div data-lazy-chunk-state="loading" className="flex items-center justify-between gap-2 text-[12px] font-medium">
        <span role="status" id={titleId}>{copy.loading}</span>
        {onDismiss && <button type="button" className={button} onClick={this.dismiss}>{copy.dismiss}</button>}
      </div>
    );

    // 加载和失败期间也使用原生模态栈。切换到刷新确认时让焦点落在取消按钮上。
    if (modal) {
      return (
        <PromptDialog key={confirmReload ? 'confirm' : 'panel'} titleId={titleId} onClose={this.dismiss}>
          {content}
        </PromptDialog>
      );
    }
    return (
      <div className="fixed left-2.5 right-2.5 bottom-3 z-40 flex justify-center pointer-events-none">
        <div
          className={failed
            ? 'pointer-events-auto w-full max-w-[360px] rounded-[20px] hig-material-elevated p-4'
            : 'px-3.5 py-2 rounded-full hig-material-elevated'}
          style={{ color: 'var(--md-sys-color-on-surface)' }}
        >
          {content}
        </div>
      </div>
    );
  }

  render(): ReactNode {
    if (this.state.failed) return this.fallback();
    return <Suspense fallback={this.fallback()}>{this.props.children}</Suspense>;
  }
}

export function LazyChunkBoundary(props: LazyChunkBoundaryProps) {
  const { locale } = useI18n();
  return <LazyChunkErrorBoundary {...props} titleId={useId()} copy={LAZY_CHUNK_COPY[locale]} />;
}

/** Keep the panel's close action available while its code is loading or unavailable. */
export function lazyPanel<K extends string, M extends Record<K, ComponentType<any>>>(
  load: () => Promise<M>,
  exportName: K
) {
  type Props = ComponentProps<M[K]> & { onClose: () => void };
  const loader = createRetryableLazy<ComponentType<Props>>(
    async () => ({ default: (await load())[exportName] }),
    { exportName }
  );
  return function LazyPanel(props: Props) {
    const [Panel, setPanel] = useState(loader.getComponent);
    return (
      <LazyChunkBoundary variant="modal" onDismiss={props.onClose} onRetry={() => setPanel(loader.reset())}>
        <Panel {...props} />
      </LazyChunkBoundary>
    );
  };
}
