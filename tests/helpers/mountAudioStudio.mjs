import { createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '../../src/i18n/translations.tsx';
import App from '../../src/App.tsx';
import '../../src/index.css';

// Keep the document alive after unmount so that the browser cannot clean up audio for us.
export function mountAudioStudio() {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(createElement(StrictMode, null, createElement(I18nProvider, null, createElement(App))));
  return () => root.unmount();
}
