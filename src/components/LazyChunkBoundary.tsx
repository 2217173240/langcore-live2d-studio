import React, { Component, Suspense, type ErrorInfo, type ReactNode } from 'react';
import { useI18n } from '../i18n/translations';
import { LAZY_CHUNK_COPY, type LazyChunkCopy } from './lazyChunkLoader';

interface BoundaryInnerProps {
  variant: 'modal' | 'chrome';
  copy: LazyChunkCopy;
  safetyNote?: string;
  resetKey?: string | number;
  onRetry: () => void;
  onReload?: () => void;
  onDismiss?: () => void;
  children: ReactNode;
}

interface BoundaryInnerState {
  error: Error | null;
  confirmReload: boolean;
  retryFailures: number;
}

class LazyChunkErrorBoundaryInner extends Component<BoundaryInnerProps, BoundaryInnerState> {
  state: BoundaryInnerState = { error: null, confirmReload: false, retryFailures: 0 };

  static getDerivedStateFromError(error: Error): Partial<BoundaryInnerState> {
    return { error, confirmReload: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.warn('Lazy chunk failed to load:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: BoundaryInnerProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, confirmReload: false });
    }
  }

  private handleRetry = (): void => {
    this.props.onRetry();
    this.setState((prev) => ({
      error: null,
      confirmReload: false,
      retryFailures: prev.retryFailures + 1,
    }));
  };

  private handleRequestReload = (): void => {
    this.setState({ confirmReload: true });
  };

  private handleCancelReload = (): void => {
    this.setState({ confirmReload: false });
  };

  private handleConfirmReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    window.location.reload();
  };

  private handleDismiss = (): void => {
    if (this.state.error) {
      this.props.onRetry();
    }
    this.setState({ error: null, confirmReload: false, retryFailures: 0 });
    this.props.onDismiss?.();
  };

  render(): ReactNode {
    const { variant, copy, safetyNote, onDismiss, children } = this.props;
    if (this.state.error) {
      const containerClass =
        variant === 'chrome'
          ? 'fixed left-2.5 right-2.5 bottom-3 z-40 flex justify-center pointer-events-none'
          : 'fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/25';

      return (
        <div
          className={containerClass}
          data-lazy-chunk-state="error"
          data-lazy-chunk-reload-confirm={this.state.confirmReload ? 'true' : undefined}
        >
          <div
            role="alert"
            className="pointer-events-auto w-full max-w-[360px] rounded-[20px] hig-material-elevated p-4 flex flex-col gap-2.5"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            {this.state.confirmReload ? (
              <>
                <p className="text-[13px] font-semibold leading-snug">{copy.reloadConfirmTitle}</p>
                <p className="text-[12px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                  {copy.reloadConfirmBody}
                </p>
                {safetyNote && (
                  <p
                    className="text-[11.5px] font-medium px-2.5 py-1.5 rounded-[10px]"
                    style={{
                      background: 'var(--md-sys-color-secondary-container)',
                      color: 'var(--md-sys-color-on-secondary-container)',
                    }}
                  >
                    {safetyNote}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={this.handleCancelReload}
                    className="md3-interactive px-3 py-1.5 rounded-full text-[12px] font-medium cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-surface-container-high)',
                      color: 'var(--md-sys-color-on-surface)',
                    }}
                  >
                    {copy.reloadCancelAction}
                  </button>
                  <button
                    type="button"
                    onClick={this.handleConfirmReload}
                    className="md3-interactive px-3.5 py-1.5 rounded-full text-[12px] font-semibold cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-error)',
                      color: 'var(--md-sys-color-on-error, #ffffff)',
                    }}
                  >
                    {copy.reloadConfirmAction}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-[13px] font-semibold leading-snug">{copy.errorTitle}</p>
                <p className="text-[12px] leading-relaxed text-[var(--md-sys-color-on-surface-variant)]">
                  {copy.errorBody}
                </p>
                {this.state.retryFailures > 0 && (
                  <p
                    data-lazy-chunk-stale-hint="true"
                    className="text-[11.5px] leading-snug px-2.5 py-1.5 rounded-[10px]"
                    style={{
                      background: 'var(--md-sys-color-error-container)',
                      color: 'var(--md-sys-color-on-error-container)',
                    }}
                  >
                    {copy.staleChunkHint}
                  </p>
                )}
                {safetyNote && (
                  <p
                    className="text-[11.5px] font-medium px-2.5 py-1.5 rounded-[10px]"
                    style={{
                      background: 'var(--md-sys-color-secondary-container)',
                      color: 'var(--md-sys-color-on-secondary-container)',
                    }}
                  >
                    {safetyNote}
                  </p>
                )}
                <div className="flex items-center justify-end gap-2 pt-1">
                  {onDismiss && (
                    <button
                      type="button"
                      onClick={this.handleDismiss}
                      className="md3-interactive px-3 py-1.5 rounded-full text-[12px] font-medium cursor-pointer"
                      style={{
                        background: 'var(--md-sys-color-surface-container-high)',
                        color: 'var(--md-sys-color-on-surface)',
                      }}
                    >
                      {copy.dismiss}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={this.handleRequestReload}
                    className="md3-interactive px-3 py-1.5 rounded-full text-[12px] font-medium cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-surface-container-high)',
                      color: 'var(--md-sys-color-on-surface)',
                    }}
                  >
                    {copy.reload}
                  </button>
                  <button
                    type="button"
                    onClick={this.handleRetry}
                    className="md3-interactive px-3.5 py-1.5 rounded-full text-[12px] font-semibold cursor-pointer"
                    style={{
                      background: 'var(--md-sys-color-primary)',
                      color: 'var(--md-sys-color-on-primary)',
                    }}
                  >
                    {copy.retry}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      );
    }

    const loadingFallback =
      variant === 'chrome' ? (
        <div
          className="fixed left-1/2 -translate-x-1/2 bottom-3 z-30 pointer-events-none"
          data-lazy-chunk-state="loading"
        >
          <div
            role="status"
            aria-live="polite"
            className="px-3.5 py-2 rounded-full hig-material-elevated text-[12px] font-medium"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            {copy.loading}
          </div>
        </div>
      ) : (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/15"
          data-lazy-chunk-state="loading"
        >
          <div
            role="status"
            aria-live="polite"
            className="px-4 py-2.5 rounded-full hig-material-elevated text-[12px] font-medium flex items-center gap-2"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            <span>{copy.loading}</span>
            {onDismiss && (
              <button
                type="button"
                onClick={this.handleDismiss}
                className="ml-1 px-2 py-0.5 rounded-full text-[11px] cursor-pointer"
                style={{
                  background: 'var(--md-sys-color-surface-container-high)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                {copy.dismiss}
              </button>
            )}
          </div>
        </div>
      );

    return <Suspense fallback={loadingFallback}>{children}</Suspense>;
  }
}

export interface LazyChunkBoundaryProps {
  variant: 'modal' | 'chrome';
  safetyNote?: string;
  resetKey?: string | number;
  onRetry: () => void;
  onReload?: () => void;
  onDismiss?: () => void;
  children: ReactNode;
}

/**
 * Local Suspense + ErrorBoundary for on-demand UI chunks: shows a visible loading state
 * during slow fetches and a non-destructive retry/dismiss fallback on chunk failure
 * without unmounting the main Studio canvas or losing in-progress edits, while explicitly
 * warning and confirming before triggering a full page reload.
 */
export const LazyChunkBoundary: React.FC<LazyChunkBoundaryProps> = ({
  variant,
  safetyNote,
  resetKey,
  onRetry,
  onReload,
  onDismiss,
  children,
}) => {
  const { locale } = useI18n();
  const copy = LAZY_CHUNK_COPY[locale];
  return (
    <LazyChunkErrorBoundaryInner
      variant={variant}
      copy={copy}
      safetyNote={safetyNote}
      resetKey={resetKey}
      onRetry={onRetry}
      onReload={onReload}
      onDismiss={onDismiss}
    >
      {children}
    </LazyChunkErrorBoundaryInner>
  );
};
