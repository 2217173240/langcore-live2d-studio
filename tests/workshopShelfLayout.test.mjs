import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveWorkshopEscapeAction,
  shouldDismissWorkshopOnOutsidePointerDown,
} from '../src/workshop/workshopShelfLayout.ts';

test('Escape dismiss logic prioritizes child copied dialog and respects IME / external modals', () => {
  assert.equal(
    resolveWorkshopEscapeAction({ open: true, promptOpen: false, key: 'Escape' }),
    'panel',
  );
  assert.equal(
    resolveWorkshopEscapeAction({ open: true, promptOpen: true, key: 'Escape' }),
    'prompt',
  );
  assert.equal(
    resolveWorkshopEscapeAction({
      open: true,
      promptOpen: false,
      key: 'Escape',
      isComposing: true,
    }),
    'none',
  );
  assert.equal(
    resolveWorkshopEscapeAction({
      open: true,
      promptOpen: false,
      key: 'Escape',
      hasExternalModal: true,
    }),
    'none',
  );
  assert.equal(
    resolveWorkshopEscapeAction({ open: false, promptOpen: false, key: 'Escape' }),
    'none',
  );
  assert.equal(
    resolveWorkshopEscapeAction({ open: true, promptOpen: false, key: 'Enter' }),
    'none',
  );
});

test('outside pointerdown dismiss ignores inside clicks, child prompt dialog, and external modals', () => {
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: false,
      isInsidePanel: false,
    }),
    true,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: false,
      isInsidePanel: true,
    }),
    false,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: true,
      isInsidePanel: false,
    }),
    false,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: true,
      promptOpen: false,
      isInsidePanel: false,
      hasExternalModal: true,
    }),
    false,
  );
  assert.equal(
    shouldDismissWorkshopOnOutsidePointerDown({
      open: false,
      promptOpen: false,
      isInsidePanel: false,
    }),
    false,
  );
});
