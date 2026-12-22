import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { I18nProvider } from './i18n/translations';
import { installFastTooltips } from './utils/fastTooltip';

const App = lazy(() => import('./App'));
const PetApp = lazy(() => import('./PetApp'));

const appFallback = (
  <div
    className="fixed inset-0"
    style={{ backgroundColor: 'var(--stage-radial-b, #0e131f)' }}
    aria-hidden="true"
  />
);

const isPetMode =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mode') === 'pet';

if (typeof document !== 'undefined') {
  if (isPetMode) {
    document.documentElement.classList.add('pet-transparent-mode');
    document.body.classList.add('pet-transparent-mode');
  }
  installFastTooltips(document);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      {isPetMode ? (
        <Suspense fallback={null}>
          <PetApp />
        </Suspense>
      ) : (
        <Suspense fallback={appFallback}>
          <App />
        </Suspense>
      )}
    </I18nProvider>
  </StrictMode>
);
