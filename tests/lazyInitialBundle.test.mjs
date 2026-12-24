import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('App.tsx lazy-loads MobileStudioChrome and secondary modals out of the initial desktop chunk', () => {
  // No eager runtime imports for mobile shell or closed-by-default dialogs
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bMobileStudioChrome\b[^}]*\}\s*from\s*'\.\/components\/MobileStudioChrome'/);
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bCubismExportDialog\b[^}]*\}\s*from\s*'\.\/components\/CubismExportDialog'/);
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bPrivacyConfirmDialog\b[^}]*\}\s*from\s*'\.\/components\/PrivacyConfirmDialog'/);
  assert.doesNotMatch(appSource, /import\s*\{[^}]*\bShortcutHelpModal\b[^}]*\}\s*from\s*'\.\/components\/ShortcutHelpModal'/);

  // Lazy boundaries are wired
  assert.match(appSource, /const LazyMobileStudioChrome = lazy\(/);
  assert.match(appSource, /const LazyCubismExportDialog = lazy\(/);
  assert.match(appSource, /const LazyPrivacyConfirmDialog = lazy\(/);
  assert.match(appSource, /const LazyShortcutHelpModal = lazy\(/);

  // Secondary dialogs are gated on open/result state so their chunks never fetch on initial render
  assert.match(appSource, /!isObsMode && shortcutsOpen &&[\s\S]{0,120}<LazyShortcutHelpModal/);
  assert.match(appSource, /!isObsMode && cubismExportResult &&[\s\S]{0,120}<LazyCubismExportDialog/);
  assert.match(appSource, /!isObsMode && privacyConfirmOpen &&[\s\S]{0,120}<LazyPrivacyConfirmDialog/);
});
