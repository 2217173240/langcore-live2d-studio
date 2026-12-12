import { createElement, lazy, Suspense, useState, type ComponentType } from 'react';
import { useI18n } from '../i18n/translations';

// Keep a tool mounted after first use so closing its panel preserves notes and in-progress inputs.
export function lazyTool<P extends object>(load: () => Promise<ComponentType<P>>, shown?: (props: P) => boolean) {
  // The browser may remember a failed module URL even after connectivity returns.
  function LoadFailure(props: P) {
    const { t } = useI18n();
    if (shown && !shown(props)) return null;
    return <div role="alert" className="fixed z-[100] top-24 left-1/2 -translate-x-1/2 px-4 py-2 rounded-xl hig-material">
      <button type="button" className="cursor-pointer underline" onClick={() => window.location.reload()}>
        {t.reloadTool}
      </button>
    </div>;
  }
  const View = lazy(async () => {
    try {
      return { default: await load() };
    } catch (error) {
      console.error('Studio tool failed to load', error);
      return { default: LoadFailure };
    }
  });
  function Tool(props: P) {
    const [opened, setOpened] = useState(!shown);
    if (!opened) {
      if (!shown?.(props)) return null;
      setOpened(true);
    }
    return <Suspense fallback={null}>{createElement(View, props)}</Suspense>;
  }
  return Tool;
}
