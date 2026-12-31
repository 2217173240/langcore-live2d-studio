import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { I18nProvider, useI18n } from '../../src/i18n/translations.tsx';

// A newly mounted consumer reads the persisted choice, independently of the open Studio.
export function savedLanguage(parts = []) {
  let saved;
  function Reader() {
    const { locale, t, getPartLabel } = useI18n();
    saved = { locale, t, labels: parts.map(getPartLabel) };
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    flushSync(() => root.render(createElement(I18nProvider, null, createElement(Reader))));
    return saved;
  } finally {
    root.unmount();
  }
}
