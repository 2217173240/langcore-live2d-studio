import { createElement, useLayoutEffect, useState, type ComponentType } from 'react';
import { useI18n } from '../i18n/translations';

// Keep a tool mounted after first use so closing its panel preserves notes and in-progress inputs.
export function lazyTool<P extends object>(
  load: () => Promise<ComponentType<P>>,
  shown?: (props: P) => boolean,
  dismiss?: (props: P) => void,
) {
  // The browser may remember a failed module URL even after connectivity returns.
  function LoadFailure(props: P) {
    const { t } = useI18n();
    if (shown && !shown(props)) return null;
    return <div role="alert" className="fixed z-[100] top-24 left-1/2 -translate-x-1/2 px-4 py-2 rounded-xl hig-material">
      {dismiss && <button type="button" className="mr-3 cursor-pointer" onClick={() => dismiss(props)}>{t.closePanel}</button>}
      <button type="button" className="cursor-pointer underline" onClick={() => window.location.reload()}>
        {t.reloadTool}
      </button>
    </div>;
  }
  // An independently loaded panel can mount as soon as its module resolves.
  // Share the promise, but never update a closed or unmounted panel from a late import.
  let ready: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  function prepare() {
    if (!pending) {
      pending = load().catch(error => {
        console.error('Studio tool failed to load', error);
        return LoadFailure;
      }).then(component => ready = component);
    }
    return pending;
  }
  function Tool(props: P) {
    const active = shown?.(props) ?? true;
    const [View, setView] = useState(() => active ? ready : undefined);
    useLayoutEffect(() => {
      if (!active || View) return;
      if (ready) return setView(() => ready);
      let closed = false;
      void prepare().then(component => {
        if (!closed) setView(() => component);
      });
      return () => { closed = true; };
    }, [active, View]);
    return View ? createElement(View, props) : null;
  }
  Tool.prepare = () => {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (navigator.onLine && !connection?.saveData) void prepare();
  };
  return Tool;
}
